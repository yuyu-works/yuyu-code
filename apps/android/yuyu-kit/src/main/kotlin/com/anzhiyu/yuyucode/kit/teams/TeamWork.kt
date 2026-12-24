package com.anzhiyu.yuyucode.kit.teams

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Something that the user asked for in a team, about one request, device or project where there are several. */
data class TeamTask(val kind: Kind, val team: String, val about: String = "") {
    enum class Kind { JOIN, TURN_DOWN, ASK, WITHDRAW, CHECK, APPROVE, DECLINE, REVOKE, REPLACE, RENEW_KEY }
}

/** What a [TeamTask] waits for before it goes on by itself. */
enum class TeamWait { SERVER, SIGN_IN, KEYS }

/** How far a [TeamTask] is. */
sealed interface TeamProgress {
    data class Running(val waitsFor: TeamWait? = null) : TeamProgress

    data class Stuck(val trouble: TeamTrouble) : TeamProgress

    data object Done : TeamProgress
}

/**
 * Does what the user asks for in teams, each [TeamTask] once at a time. One goes on by itself once the server can be
 * reached, the user has signed in or the team has changed its keys, for as long as somebody waits for it. All of it
 * is to be called from one thread, the one that [scope] runs on.
 */
class TeamWork(private val scope: CoroutineScope) {
    private val current = MutableStateFlow<Map<TeamTask, TeamProgress>>(emptyMap())
    private val jobs = HashMap<TeamTask, Job>()

    /** How far everything is that was started and not ended. */
    val progress: StateFlow<Map<TeamTask, TeamProgress>> = current.asStateFlow()

    /** Starts [task] in [teams] unless it is under way. [block] says what stood in its way, and may be run again. */
    fun start(teams: TeamDirectory, task: TeamTask, block: suspend (TeamDirectory) -> TeamTrouble?) {
        if (current.value[task] is TeamProgress.Running) return
        val before = jobs[task]
        show(task, TeamProgress.Running())
        jobs[task] = scope.launch {
            // One that was ended may still have something under way.
            before?.join()
            val trouble = finish(teams, task, block)
            show(task, trouble?.let(TeamProgress::Stuck) ?: TeamProgress.Done)
        }
    }

    /**
     * Nobody waits for [task] any more, or its outcome was seen. What the server is being asked at the moment
     * comes to its end, and nothing is asked after that.
     */
    fun end(task: TeamTask) {
        jobs[task]?.cancel()
        current.update { it - task }
    }

    fun endAll() = current.value.keys.forEach(::end)

    private suspend fun finish(
        teams: TeamDirectory,
        task: TeamTask,
        block: suspend (TeamDirectory) -> TeamTrouble?,
    ): TeamTrouble? {
        while (true) {
            val trouble = withContext(NonCancellable) { block(teams) }
            currentCoroutineContext().ensureActive()
            val waitsFor = when (trouble) {
                TeamTrouble.UNREACHABLE -> TeamWait.SERVER
                TeamTrouble.SIGN_IN -> TeamWait.SIGN_IN
                TeamTrouble.REKEYING -> TeamWait.KEYS
                else -> return trouble
            }
            show(task, TeamProgress.Running(waitsFor))
            if (waitsFor == TeamWait.KEYS) {
                teams.look(task.team)
                teams.changeKeys()
            }
            delay(PAUSE_MS)
        }
    }

    private fun show(task: TeamTask, progress: TeamProgress) = current.update { it + (task to progress) }

    private companion object {
        const val PAUSE_MS = 4_000L
    }
}
