package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** What sending a message does while a turn is already running on this device. */
@Serializable
enum class RunningSendMode(val rawValue: String) {
    /** Adds the message to the queue until the running turn finishes. */
    @SerialName("queue")
    QUEUE("queue"),

    /** Steers the message into the running turn right away when the agent supports steering. */
    @SerialName("steer")
    STEER("steer");

    /**
     * Resolves the active delivery mode for a running turn given the agent's steering capability.
     * Agents that cannot steer always fall back to queueing rather than cancelling the turn.
     */
    fun effectiveMode(supportsSteering: Boolean): RunningSendMode =
        if (this == STEER && supportsSteering) STEER else QUEUE

    /** Returns the opposite running-turn action, used for long-press alternate send. */
    val alternate: RunningSendMode
        get() = if (this == STEER) QUEUE else STEER

    companion object {
        /** Storage key for this device's running-turn send behavior. */
        const val STORAGE_KEY: String = "runningSendMode"

        /** Resolves a stored raw value, falling back to [QUEUE] when absent or unrecognized. */
        fun resolve(rawValue: String?): RunningSendMode =
            entries.firstOrNull { it.rawValue == rawValue } ?: QUEUE
    }
}

/** Device-local input and sending preference keys and defaults. */
object ComposerPreferences {
    /** Storage key for whether Return submits a message instead of inserting a newline. */
    const val RETURN_TO_SEND_KEY: String = "returnToSend"

    /** Storage key for what sending does while a turn is running. */
    const val RUNNING_SEND_MODE_KEY: String = RunningSendMode.STORAGE_KEY
}

/** Hardware keyboard modifier flags relevant to Return-key handling in a composer. */
data class ReturnKeyModifiers(
    val shift: Boolean = false,
    val alt: Boolean = false,
    val meta: Boolean = false,
    val ctrl: Boolean = false,
) {
    val isEmpty: Boolean get() = !shift && !alt && !meta && !ctrl
}

/** Action resolved for a Return or Enter key press in a multi-line composer field. */
enum class ReturnKeyAction {
    /** Pass the event through without intervention (e.g. active IME composition or default newline). */
    PASSTHROUGH,

    /** Insert a literal newline without triggering submission. */
    INSERT_NEWLINE,

    /** Submit the message without inserting a newline. */
    SUBMIT,
}

/** Pure rules for soft and hardware Return-key handling in multi-line composers. */
object ReturnKeyPolicy {
    /**
     * Resolves how a hardware Return or Keypad Enter press should behave.
     *
     * - IME composition (`isComposing == true`) always passes through so candidates commit normally.
     * - When `returnToSend` is on: plain Return and Meta/Cmd+Return submit; Shift+Return and
     *   Alt+Return insert a newline.
     * - When `returnToSend` is off: Meta/Cmd+Return submits; plain Return and Shift+Return pass
     *   through to insert a newline.
     */
    fun resolveHardwareReturn(
        returnToSend: Boolean,
        hasSubmitHandler: Boolean,
        isComposing: Boolean,
        modifiers: ReturnKeyModifiers,
    ): ReturnKeyAction {
        if (isComposing || !hasSubmitHandler) return ReturnKeyAction.PASSTHROUGH
        if (modifiers.ctrl) return ReturnKeyAction.PASSTHROUGH

        if (modifiers.meta && !modifiers.shift && !modifiers.alt) {
            return ReturnKeyAction.SUBMIT
        }

        if (!returnToSend) {
            return ReturnKeyAction.PASSTHROUGH
        }

        if (modifiers.isEmpty) {
            return ReturnKeyAction.SUBMIT
        }

        if (!modifiers.meta && (modifiers.shift || modifiers.alt)) {
            return ReturnKeyAction.INSERT_NEWLINE
        }

        return ReturnKeyAction.PASSTHROUGH
    }

    /**
     * Returns `true` when a soft-keyboard Return key press should be intercepted as a submit
     * action instead of inserting a newline.
     */
    fun shouldSubmitSoftReturn(
        returnToSend: Boolean,
        hasSubmitHandler: Boolean,
        isComposing: Boolean,
        isPasting: Boolean,
        isInsertingNewline: Boolean,
        replacementText: String,
    ): Boolean {
        if (!returnToSend || !hasSubmitHandler || isComposing || isPasting || isInsertingNewline) {
            return false
        }
        return replacementText == "\n"
    }
}
