package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.teams.InviteAnswer
import com.anzhiyu.yuyucode.kit.teams.InvitePreview
import com.anzhiyu.yuyucode.kit.teams.TeamInvitation

/**
 * The invitation to a team that the user is looking at. Whoever has it can take it up, so it is only in memory. It
 * stays as long as its page does, also below the pages that add its server or sign in there.
 */
@Stable
internal class OpenInvitation {
    /** What the user put in, or the link that was opened. */
    var text by mutableStateOf("")
        private set

    /** Whether the user is done with [text]. */
    var isEntered by mutableStateOf(false)
        private set

    /** What [text] says then, or null when it is not all of an invitation. */
    var invitation: TeamInvitation? by mutableStateOf(null)
        private set

    /** It came as a link, so there is no page of its own before it. */
    var isLink by mutableStateOf(false)
        private set

    /** The server that the user chose, by its key, where the invitation does not say how to get there. */
    var server: String? by mutableStateOf(null)

    /** What came of reading it on its server. */
    var answer: InviteAnswer? by mutableStateOf(null)
        private set

    /** Its page stands over the welcome, as the app was not set up yet when the link was opened. */
    var isOverWelcome by mutableStateOf(false)

    /** How many pages show it right now. One that goes away still does until it is gone. */
    var pages = 0

    val preview: InvitePreview? get() = (answer as? InviteAnswer.Shown)?.preview

    fun type(text: String) {
        this.text = text
    }

    /** The user is done with [text], and wants to see what it is an invitation to. */
    fun view() {
        invitation = TeamInvitation.of(text)
        isEntered = true
    }

    fun open(link: String) {
        clear()
        text = link
        isLink = true
        view()
    }

    /** Back to where the text is put in, with what is there or without it. */
    fun edit(isAnew: Boolean = false) {
        val kept = if (isAnew) "" else text
        val wasOverWelcome = isOverWelcome
        clear()
        text = kept
        isOverWelcome = wasOverWelcome
    }

    fun note(read: TeamInvitation, answer: InviteAnswer) {
        if (read === invitation) this.answer = answer
    }

    fun forgetAnswer() {
        answer = null
    }

    fun clear() {
        text = ""
        isEntered = false
        invitation = null
        isLink = false
        server = null
        answer = null
        isOverWelcome = false
    }
}
