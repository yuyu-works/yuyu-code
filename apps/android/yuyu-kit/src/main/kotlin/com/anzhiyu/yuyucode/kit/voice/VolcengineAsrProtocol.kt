package com.anzhiyu.yuyucode.kit.voice

import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import kotlin.math.PI
import kotlin.math.sin
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.Request
import okio.ByteString
import okio.ByteString.Companion.toByteString

/** See docs/volcengine-asr.md for the shared SAUC v3 wire format. */
internal object VolcengineAsrProtocol {
    const val CHUNK_BYTES = 6400
    private const val MAX_REPLY_BYTES = 1024 * 1024

    fun upgrade(credentials: VolcengineCredentials): Request {
        if (!credentials.isConfigured) throw VolcengineAsrException(VolcengineErrorKind.CREDENTIALS)
        return Request.Builder()
            .url("wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async")
            .header("X-Api-Resource-Id", credentials.effectiveResourceId)
            .header("X-Api-Request-Id", UUID.randomUUID().toString())
            .header("X-Api-Connect-Id", UUID.randomUUID().toString())
            .header("X-Api-Sequence", "-1")
            .apply {
                when (credentials.authMode) {
                    VolcengineAuthMode.API_KEY -> header("X-Api-Key", credentials.apiKey.trim())
                    VolcengineAuthMode.APP_AND_TOKEN -> {
                        header("X-Api-App-Key", credentials.appId.trim())
                        header("X-Api-Access-Key", credentials.accessToken.trim())
                    }
                }
            }.build()
    }

    fun configuration(polish: VolcenginePolishOptions): ByteString {
        val json = buildJsonObject {
            putJsonObject("user") {
                put("uid", "yuyu-android")
                put("platform", "Android")
            }
            putJsonObject("audio") {
                put("format", "pcm")
                put("codec", "raw")
                put("rate", 16_000)
                put("bits", 16)
                put("channel", 1)
            }
            putJsonObject("request") {
                put("model_name", "bigmodel")
                put("enable_punc", polish.enablePunctuation)
                put("enable_itn", polish.enableItn)
                put("enable_ddc", polish.enableDisfluencyCorrection)
                put("enable_nonstream", polish.enableTwoPass)
                put("show_utterances", true)
                put("result_type", "full")
            }
        }
        return frame(0x11, 0x11, 1, json.toString().encodeToByteArray())
    }

    fun audio(sequence: Int, pcm: ByteArray): ByteString =
        frame(if (sequence < 0) 0x23 else 0x21, 0x01, sequence, pcm)

    private fun frame(typeAndFlags: Int, encoding: Int, sequence: Int, data: ByteArray): ByteString {
        val payload = ByteArrayOutputStream()
        GZIPOutputStream(payload).use { it.write(data) }
        return ByteBuffer.allocate(12 + payload.size())
            .put(0x11).put(typeAndFlags.toByte()).put(encoding.toByte()).put(0)
            .putInt(sequence).putInt(payload.size()).put(payload.toByteArray())
            .array().toByteString()
    }

    data class Transcript(val text: String?, val final: Boolean)

    fun decode(message: ByteString): Transcript {
        try {
            require(message.size <= MAX_REPLY_BYTES)
            val input = DataInputStream(message.toByteArray().inputStream())
            val version = input.readUnsignedByte()
            val headerBytes = (version and 15) * 4
            require(version shr 4 == 1 && headerBytes >= 4)
            val flags = input.readUnsignedByte()
            val type = flags shr 4
            require(type == 9 || type == 15)
            val encoding = input.readUnsignedByte()
            input.skipBytes(headerBytes - 3)
            if (flags and 1 != 0) input.readInt()
            if (flags and 4 != 0) input.readInt()
            val errorCode = if (type == 15) input.readInt() else null
            val size = input.readInt()
            require(size == input.available())
            val payload = when (encoding and 15) {
                0 -> input.readBytes()
                1 -> decompress(input)
                else -> throw VolcengineAsrException(VolcengineErrorKind.SERVER)
            }.decodeToString()
            if (errorCode != null) throw failure(code = errorCode, message = payload)
            require(encoding shr 4 == 1)
            val root = Json.parseToJsonElement(payload).jsonObject
            val code = (root["code"] ?: root["status_code"])?.jsonPrimitive?.int
            val error = root["error"]?.takeUnless { it == JsonNull || it == JsonPrimitive("") }
            if (error != null || (code != null && code != 0 && code != 20000000)) {
                throw failure(code = code, message = (error ?: root["message"]).toString())
            }
            val result = when (val value = root["result"]) {
                is JsonObject -> value
                is JsonArray -> value.firstOrNull()?.jsonObject
                else -> null
            }
            val text = result?.get("text")?.jsonPrimitive?.let {
                require(it.isString)
                it.content
            }
            val final = flags and 2 != 0
            if (final) require(text != null || code == 20000000)
            return Transcript(text, final)
        } catch (e: VolcengineAsrException) {
            throw e
        } catch (_: Exception) {
            // Neither raw server errors nor parser exceptions should reach logs or the UI.
            throw VolcengineAsrException(VolcengineErrorKind.SERVER)
        }
    }

    private fun decompress(input: DataInputStream): ByteArray {
        val output = ByteArrayOutputStream()
        GZIPInputStream(input).use { stream ->
            val bytes = ByteArray(8192)
            while (true) {
                val n = stream.read(bytes)
                if (n < 0) break
                require(output.size() + n <= MAX_REPLY_BYTES)
                output.write(bytes, 0, n)
            }
        }
        return output.toByteArray()
    }

    fun failure(http: Int? = null, code: Int? = null, message: String? = null): VolcengineAsrException {
        val detail = message.orEmpty().lowercase()
        val kind = when {
            http == 402 || http == 429 || code == 402 || code == 429 -> VolcengineErrorKind.QUOTA
            code == 45000081 || http == 408 || code == 408 -> VolcengineErrorKind.NETWORK
            code == 55000031 -> VolcengineErrorKind.SERVER
            quotaTerms.any { detail.contains(it) } -> VolcengineErrorKind.QUOTA
            http == 401 || http == 403 || code == 401 || code == 403 ||
                authTerms.any { detail.contains(it) } -> VolcengineErrorKind.CREDENTIALS
            code == 45000001 || code == 45000002 || code == 45000151 -> VolcengineErrorKind.AUDIO
            else -> VolcengineErrorKind.SERVER
        }
        return VolcengineAsrException(kind)
    }

    private val quotaTerms = listOf(
        "quota", "balance", "arrears", "overdue", "exhausted", "insufficient", "concurren", "rate limit",
        "too many requests", "qps", "额度", "余额", "欠费", "超限", "并发", "配额",
    )
    private val authTerms = listOf(
        "auth", "forbidden", "invalid key", "api key", "api-key", "access key", "token", "app key", "appid",
        "signature", "permission", "resource not granted", "resource id", "鉴权", "认证", "密钥", "无权限",
    )

    /** Three 200 ms packets of synthetic PCM for the credential check. */
    fun testAudio(): ByteArray {
        val samples = 9600
        val pcm = ByteBuffer.allocate(samples * 2).order(ByteOrder.LITTLE_ENDIAN)
        repeat(samples) { i ->
            val phase = 2 * PI * 220 * i / 16_000
            val wave = 0.6 * sin(phase) + 0.4 * sin(phase * 2)
            pcm.putShort((wave * sin(PI * i / samples) * 8000).toInt().toShort())
        }
        return pcm.array()
    }
}
