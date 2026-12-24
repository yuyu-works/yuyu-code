package com.anzhiyu.yuyucode.android.app

import android.content.SharedPreferences
import androidx.compose.runtime.Stable
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.teams.ServerTeams
import com.anzhiyu.yuyucode.kit.teams.TeamDirectory
import com.anzhiyu.yuyucode.kit.teams.TeamResourceView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Which team is open on each server, and what the pages about teams ask of the server in use. */
@Stable
internal class AppTeams(
    private val scope: CoroutineScope,
    private val prefs: SharedPreferences,
    /** The teams of the server in use, or null without any in the app. */
    private val inUse: () -> ServerTeams?,
) {
    private val _open = MutableStateFlow(readOpen())
    private val _checking = MutableStateFlow<Set<String>>(emptySet())
    private val _passed = MutableStateFlow<Set<String>>(emptySet())

    /** What was opened last, by the server's key: a team's id, or [COMPUTERS]. */
    val open: StateFlow<Map<String, String>> = _open.asStateFlow()

    /** The stopped teams that are being checked again. */
    val checking: StateFlow<Set<String>> = _checking.asStateFlow()

    /** The stops whose page the user went past to what is saved, until the app starts anew. */
    val passed: StateFlow<Set<String>> = _passed.asStateFlow()

    fun open(serverKey: String, team: String) {
        if (inUse() != null && _open.value[serverKey] != team) remember(_open.value + (serverKey to team))
    }

    /** Forgets what was open on a server that was removed. */
    fun forgetServer(serverKey: String) {
        if (serverKey in _open.value) remember(_open.value - serverKey)
    }

    /** Reads the teams of the server in use again. */
    suspend fun read() {
        directory?.refresh()
    }

    fun readSoon() {
        scope.launch { read() }
    }

    fun pass(stop: String) = _passed.update { it + stop }

    fun checkAgain(team: String) {
        val directory = directory ?: return
        if (team in _checking.value) return
        _checking.update { it + team }
        scope.launch {
            try {
                directory.resync(team)
            } finally {
                _checking.update { it - team }
            }
        }
    }

    /** Takes a team that is over off the list. */
    fun forget(team: String) {
        val directory = directory ?: return
        scope.launch { directory.forget(team) }
    }

    fun markRead(team: String, notice: String) {
        val directory = directory ?: return
        scope.launch { directory.markRead(team, notice) }
    }

    /** The text of a resource, or null when it is not on this phone. */
    suspend fun text(team: String, resource: TeamResourceView): String? = directory?.text(team, resource)

    private val directory: TeamDirectory? get() = inUse()?.directory?.value

    private fun remember(open: Map<String, String>) {
        _open.value = open
        prefs.edit().putString(KEY_OPEN, YuyuJson.encodeToString(open)).apply()
    }

    private fun readOpen(): Map<String, String> = prefs.getString(KEY_OPEN, null)
        ?.let { saved -> runCatching { YuyuJson.decodeFromString<Map<String, String>>(saved) }.getOrNull() }
        .orEmpty()

    companion object {
        /** Stands for the computers of a server where a team could be open. */
        const val COMPUTERS = ""
        private const val KEY_OPEN = "openTeams"
    }
}
