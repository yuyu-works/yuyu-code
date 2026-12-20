package com.anzhiyu.yuyucode.kit.voice

import com.anzhiyu.yuyucode.kit.remote.SecretStore
import java.io.IOException
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

enum class VolcengineAuthMode { API_KEY, APP_AND_TOKEN }

@Serializable
data class VolcengineCredentials(
    val apiKey: String = "",
    val appId: String = "",
    val accessToken: String = "",
    val resourceId: String = DEFAULT_RESOURCE_ID,
    val authMode: VolcengineAuthMode = VolcengineAuthMode.API_KEY,
) {
    val effectiveResourceId: String get() = resourceId.trim().ifEmpty { DEFAULT_RESOURCE_ID }

    val isConfigured: Boolean
        get() = effectiveResourceId.isHeaderValue() && when (authMode) {
            VolcengineAuthMode.API_KEY -> apiKey.trim().isHeaderValue()
            VolcengineAuthMode.APP_AND_TOKEN -> appId.trim().isHeaderValue() && accessToken.trim().isHeaderValue()
        }

    private fun String.isHeaderValue() = isNotEmpty() && all { it in '!'..'~' }

    override fun toString() = "VolcengineCredentials([redacted])"

    companion object {
        const val DEFAULT_RESOURCE_ID = "volc.seedasr.sauc.duration"
    }
}

data class VolcenginePolishOptions(
    val enablePunctuation: Boolean = true,
    val enableItn: Boolean = true,
    val enableDisfluencyCorrection: Boolean = true,
    val enableTwoPass: Boolean = true,
)

class VoiceInputSecretStore(private val store: SecretStore) {
    fun load(): VolcengineCredentials? {
        val bytes = store.read(ACCOUNT) ?: return null
        // Serialization errors can quote input. Never include the record in a diagnostic.
        val credentials = try {
            Json.decodeFromString<VolcengineCredentials>(bytes.decodeToString())
        } catch (_: SerializationException) {
            throw IOException("Invalid voice credentials record")
        }
        if (!credentials.isConfigured) throw IOException("Incomplete voice credentials record")
        return credentials
    }

    fun save(credentials: VolcengineCredentials) {
        require(credentials.isConfigured) { "Invalid voice credentials" }
        val useApiKey = credentials.authMode == VolcengineAuthMode.API_KEY
        val active = credentials.copy(
            apiKey = if (useApiKey) credentials.apiKey.trim() else "",
            appId = if (useApiKey) "" else credentials.appId.trim(),
            accessToken = if (useApiKey) "" else credentials.accessToken.trim(),
            resourceId = credentials.effectiveResourceId,
        )
        store.write(Json.encodeToString(active).encodeToByteArray(), ACCOUNT)
    }

    fun clear() = store.delete(ACCOUNT)

    private companion object {
        const val ACCOUNT = "volcengine-credentials-v1"
    }
}

enum class VolcengineErrorKind { CREDENTIALS, QUOTA, NETWORK, AUDIO, SERVER }

class VolcengineAsrException(val kind: VolcengineErrorKind) : IOException("Volcengine ASR: ${kind.name}")
