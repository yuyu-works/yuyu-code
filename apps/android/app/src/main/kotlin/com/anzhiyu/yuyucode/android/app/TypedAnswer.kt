package com.anzhiyu.yuyucode.android.app

import android.content.SharedPreferences
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * An answer typed under a question's notification that was not used, as the notification that keeps
 * it says it. The words are the same on iOS.
 */
@Serializable
data class TypedAnswer(
    val text: String,
    val why: Unused = Unused.NOT_RECEIVED,
    /** The computer it was for; null for one that is not known here. */
    val computerName: String? = null,
    val owner: TypedAnswerOwner? = null,
) {
    enum class Unused {
        /** The question was answered elsewhere, or ended. */
        GONE,
        NOT_RECEIVED,
        /** It went out and no answer came, so sending it again may repeat it. */
        MAY_HAVE_ARRIVED,
    }

    val title: String
        get() = when (why) {
            Unused.GONE -> YuyuStrings.t("Your answer wasn't used")
            Unused.NOT_RECEIVED -> YuyuStrings.t("Your answer wasn't sent")
            Unused.MAY_HAVE_ARRIVED -> YuyuStrings.t("Your answer may have arrived")
        }

    val body: String
        get() {
            val computer = computerName ?: YuyuStrings.t("your computer").replaceFirstChar { it.uppercase() }
            return when (why) {
                Unused.GONE -> YuyuStrings.tf("This question is no longer waiting. You wrote: %@", text)
                Unused.NOT_RECEIVED -> YuyuStrings.tf("%@ didn't get it. You wrote: %@", computer, text)
                Unused.MAY_HAVE_ARRIVED ->
                    YuyuStrings.tf("%@ didn't answer. Look in the chat before you send it again. You wrote: %@", computer, text)
            }
        }
}

// The account is required even in local mode (an explicit null). A missing field is never local.
@Serializable
data class TypedAnswerOwner(
    val instanceKey: String,
    val accountId: String?,
    val publicKey: String,
    val signingId: String?,
)

@Serializable
internal data class SavedAnswer(
    val token: String,
    val hostId: String,
    val sessionId: String,
    val requestId: String,
    val answer: TypedAnswer,
)

/** Kept in this instance's private preferences, separate from the shared computer's draft. */
internal class TypedAnswerInbox(
    private val storage: SharedPreferences,
    private val notices: YuyuNotificationManager,
    private val ownerOf: (String) -> TypedAnswerOwner?,
) {
    private val key = "unusedTypedAnswers"

    private fun read(): List<SavedAnswer> = storage.getStringSet(key, null).orEmpty().mapNotNull {
        runCatching { Json.decodeFromString<SavedAnswer>(it) }.getOrNull()
    }

    private fun write(entries: List<SavedAnswer>) {
        if (entries.isEmpty()) storage.edit().remove(key).apply()
        else storage.edit().putStringSet(key, entries.mapTo(mutableSetOf()) { Json.encodeToString(it) }).apply()
    }

    /** Capture before the asynchronous send, even if its failure arrives under another login. */
    fun capture(hostId: String, sessionId: String, requestId: String, onGone: () -> Unit = {}): ((TypedAnswer) -> Unit)? {
        val owner = ownerOf(hostId) ?: return null
        return { answer ->
            keep(hostId, sessionId, requestId, answer.copy(owner = owner))
            if (answer.why == TypedAnswer.Unused.GONE && ownerOf(hostId) == owner) onGone()
        }
    }

    private fun keep(hostId: String, sessionId: String, requestId: String, answer: TypedAnswer) {
        val owner = answer.owner ?: return
        val saved = SavedAnswer(UUID.randomUUID().toString(), hostId, sessionId, requestId, answer)
        val others = read().filterNot {
            it.hostId == hostId && it.sessionId == sessionId && it.requestId == requestId && it.answer.owner == owner
        }
        write(others + saved)
        if (ownerOf(hostId) == owner) notices.showTypedAnswerUnused(saved)
    }

    fun syncIfNeeded() {
        if (storage.contains(key)) sync()
    }

    fun sync() {
        val visible = read().filter { it.answer.owner != null && it.answer.owner == ownerOf(it.hostId) }
        val posted = notices.retainTypedAnswers(visible.mapTo(mutableSetOf()) { it.token })
        visible.filterNot { it.token in posted }.forEach { notices.showTypedAnswerUnused(it) }
    }

    fun dismiss(token: String) {
        write(read().filterNot { it.token == token })
    }

    /** Opening a busy composer succeeds too, but leaves the answer for another tap. */
    fun open(hostId: String, sessionId: String, requestId: String, token: String, fill: (String) -> Boolean): Boolean {
        val owner = ownerOf(hostId) ?: return false
        val saved = read().firstOrNull {
            it.token == token && it.hostId == hostId && it.sessionId == sessionId &&
                it.requestId == requestId && it.answer.owner == owner
        } ?: return false
        if (!notices.keepsTypedAnswer(saved)) return false
        if (fill(saved.answer.text)) {
            dismiss(token)
            notices.cancelTypedAnswer(hostId, sessionId, requestId)
        }
        return true
    }
}
