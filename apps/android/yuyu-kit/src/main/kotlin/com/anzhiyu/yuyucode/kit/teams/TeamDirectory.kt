package com.anzhiyu.yuyucode.kit.teams

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicLong

/**
 * The teams of one account on one server, as this phone knows them. What was read stays on the phone
 * and can be read without the server. It is cleared only when a team's checked records say that this
 * phone is out, or the server's own list of teams says that the account is and the server is not being
 * put back from a backup.
 */
class TeamDirectory internal constructor(
    /** Whose teams they are. */
    val account: String,
    private val api: TeamApi,
    private val store: TeamStore,
    private val server: TeamServerSource,
    private val nowMs: () -> Long,
    private val dispatcher: CoroutineDispatcher,
    private val log: (String) -> Unit,
) {
    private val me = TeamIds.hex(account)
    private val mutex = Mutex()
    private val begun = AtomicLong()
    private val sessions = LinkedHashMap<String, TeamSession>()
    private val current = MutableStateFlow(TeamsState())

    val state: StateFlow<TeamsState> = current.asStateFlow()

    /** Shows what is kept, without asking the server. */
    suspend fun load() = alone { readKept() }

    /** Reads every team anew. A call that comes while another one waits to begin shares that one. */
    suspend fun refresh() {
        val asked = begun.get()
        alone {
            if (begun.get() > asked) return@alone
            val number = begun.incrementAndGet()
            if (!readKept()) return@alone
            current.update { it.copy(isRefreshing = true) }
            try {
                readTeams(number)
                current.update { it.copy(reach = TeamReach.ANSWERED) }
            } catch (e: TeamCallException) {
                log("Teams were not read: ${e.message}")
                current.update { it.copy(reach = reachAfter(e, it.reach)) }
            } finally {
                current.update { it.copy(isRefreshing = false) }
                publish()
            }
        }
    }

    /**
     * Checks a stopped team and its projects again, each from its first record. One goes on only when
     * all of it passes, and nothing does unless all of it came. What was kept stays until then.
     */
    suspend fun resync(team: String) = alone {
        val session = sessions[team] ?: return@alone
        try {
            val rows = api.teams()
            val position = rows.indexOfFirst { it.id == team }
            when {
                !finishClearing(session) -> Unit
                position >= 0 -> startOver(session, rows[position], position)
                else -> leave(session, rows)
            }
            current.update { it.copy(reach = TeamReach.ANSWERED) }
        } catch (e: TeamCallException) {
            log("A team was not checked again: ${e.message}")
            current.update { it.copy(reach = reachAfter(e, it.reach)) }
        } finally {
            publish()
        }
    }

    /** Takes a team that is over off the list. */
    suspend fun forget(team: String) = alone {
        if (sessions[team]?.saved?.view?.ending != TeamEnding.REMOVED) return@alone
        guarded(sessions.getValue(team)) {
            store.forget(account, team)
            sessions.remove(team)
        }
        publish()
    }

    /** Remembers that a notice was read. It stays findable. */
    suspend fun markRead(team: String, notice: String) = alone {
        val session = sessions[team] ?: return@alone
        val view = session.saved.view
        session.saved = session.saved.copy(
            readNotices = session.saved.readNotices + notice,
            view = view.copy(notices = view.notices.map { if (it.id == notice) it.copy(isRead = true) else it }),
        )
        publish()
        if (session.isStateLost) return@alone
        guarded(session) {
            session.open(store, account)
            session.saveState(store, account)
        }
        publish()
    }

    /** The text of a resource, or null when it is not on this phone. */
    suspend fun text(team: String, resource: TeamResourceView): String? = withContext(dispatcher) {
        try {
            store.read(account, team, TeamSync.resourceFile(resource.project, resource.id, resource.version))
                ?.toString(Charsets.UTF_8)
        } catch (e: TeamStoreException) {
            log("A text was not read: ${e.message}")
            null
        }
    }

    /** Whether the service answers, after [e] ended a request to it. */
    private fun reachAfter(e: TeamCallException, before: TeamReach): TeamReach = when {
        e is TeamCallException.SignInNeeded -> TeamReach.SIGN_IN
        !e.isEnough -> TeamReach.UNREACHABLE
        // It is there, and what it has is known no better than before.
        before == TeamReach.UNREACHABLE -> TeamReach.UNKNOWN
        else -> before
    }

    private suspend fun alone(block: suspend () -> Unit) = withContext(dispatcher) {
        mutex.withLock { if (!store.isClosed) block() }
    }

    private fun publish() = current.update { state ->
        state.copy(teams = sessions.values.sortedBy { it.saved.position }.map { it.shown() })
    }

    private fun TeamSession.shown(): TeamView {
        val stops = saved.stops.associateBy { it.project }
        return saved.view.copy(
            stop = stops[null] ?: trouble,
            projects = saved.view.projects.map { it.copy(stop = stops[it.id]) },
        )
    }

    /** Reads what is kept once. False while it cannot be read, as that is not to be taken for nothing. */
    private fun readKept(): Boolean {
        if (current.value.isLoaded) return true
        val teams = try {
            store.teams(account)
        } catch (e: TeamStoreException) {
            log("What is kept of teams was not read: ${e.message}")
            return false
        }
        for (team in teams) {
            val session = try {
                TeamSession.read(store, account, team) ?: continue
            } catch (e: TeamStoreException) {
                log("What is kept of a team was not read: ${e.message}")
                TeamSession(team, SavedTeam(view = TeamView(team, name = ""))).also {
                    it.isStateLost = true
                    it.trouble = damage()
                }
            }
            sessions[team] = session
            finishClearing(session)
        }
        current.update { it.copy(isLoaded = true) }
        publish()
        return true
    }

    /** Goes on with clearing a team when the app ended before all of it was gone. False while it cannot. */
    private fun finishClearing(session: TeamSession): Boolean {
        val ending = session.saved.clearing ?: return true
        return guarded(session) { clear(session, ending) }
    }

    private fun damage() = TeamStop(STATE_DAMAGED, atMs = nowMs())

    /** Runs [block], and holds the team when what is kept of it cannot be read or written. False then. */
    private inline fun guarded(session: TeamSession, block: () -> Unit): Boolean = try {
        block()
        if (!session.isStateLost) session.trouble = null
        true
    } catch (e: TeamStoreException) {
        log("What is kept of a team is out of reach: ${e.message}")
        session.trouble = damage()
        false
    }

    /** Reads the list of teams, and then each of them unless that is too much for one reading. */
    private suspend fun readTeams(number: Long) {
        val once = api.forOneReading()
        val rows = try {
            once.teams()
        } catch (e: TeamCallException.Refused) {
            // A server without teams. One that had them before does not answer as it should.
            if (e.isNotThere && sessions.isEmpty()) return
            throw e
        }
        for ((position, row) in rows.withIndex()) {
            val session = sessions.getOrPut(row.id) { TeamSession(row.id, SavedTeam(view = TeamView(row.id, row.name))) }
            session.rename(row, position)
        }
        publish()
        untilEnough {
            // Those that had no turn the last time come first.
            for (row in rows.sortedBy { sessions.getValue(it.id).lastReading }) {
                val session = sessions.getValue(row.id)
                session.lastReading = number
                try {
                    readTeam(session, row, once)
                } catch (e: TeamCallException.Refused) {
                    // Taken out of it since the list was made. The next one will not have it.
                    if (!e.isNotThere) throw e
                }
                publish()
            }
        }
        val listed = rows.mapTo(HashSet()) { it.id }
        untilEnough { for (session in sessions.values.filter { it.id !in listed }) leave(session, rows) }
    }

    /** Runs [block] up to where enough was asked for. The rest has its turn the next time. */
    private inline fun untilEnough(block: () -> Unit) = try {
        block()
    } catch (e: TeamCallException) {
        if (!e.isEnough) throw e
        log("Not all was read: ${e.message}")
    }

    private fun TeamSession.rename(row: TeamRow, position: Int) {
        val view = saved.view
        saved = if (view.ending?.isOfAccount == true) {
            // Asked back in, it starts anew.
            SavedTeam(position = position, view = TeamView(id, row.name))
        } else {
            saved.copy(position = position, view = view.copy(name = row.name), missingAtMs = null)
        }
    }

    private suspend fun readTeam(session: TeamSession, row: TeamRow, once: TeamApi) {
        if (!finishClearing(session) || session.isStateLost) return
        if (!guarded(session) { session.open(store, account) }) return
        try {
            guarded(session) { take(session, row, once) }
        } finally {
            if (session.isOpen) guardedSave(session)
        }
        report(session)
    }

    private fun guardedSave(session: TeamSession) {
        val trouble = session.trouble
        guarded(session) { session.save(store, account) }
        if (trouble != null) session.trouble = trouble
    }

    private suspend fun take(session: TeamSession, row: TeamRow, once: TeamApi) {
        val sync = TeamSync(account, session, once, store, server, nowMs, row.isRestoring)
        if (session.saved.stops.any { it.project == null }) {
            // All that counts in a stopped team is whether this phone is still in it.
            sync.look()?.let { clear(session, it) }
            return
        }
        val skipped = session.saved.stops.mapNotNullTo(HashSet()) { it.project }
        try {
            val outcome = sync.run(skipped, onProgress = ::publish)
            if (outcome is TeamSync.Outcome.Out) return clear(session, outcome.ending)
        } catch (e: TeamStopException) {
            stop(session, e)
        } finally {
            for (e in sync.stopped) stop(session, e)
        }
    }

    private fun stop(session: TeamSession, e: TeamStopException) {
        log("A team did not pass: ${e.reason}")
        val alarm = SavedAlarm(e.reason, e.project, e.head?.let(::SavedHead)).takeIf { e.isAlarm }
        val before = session.saved.stops.firstOrNull { it.project == e.project }
        // One that is found again counts from when it was found first.
        val stop = before?.takeIf { it.reason == e.reason } ?: TeamStop(e.reason, e.project, nowMs(), e.isAnotherRecord)
        session.saved = session.saved.copy(
            stops = session.saved.stops - setOfNotNull(before) + stop.copy(isConfirmed = before != null),
            alarms = session.saved.alarms + listOfNotNull(alarm?.takeIf { it !in session.saved.alarms && it !in session.reported }),
        )
    }

    private suspend fun startOver(session: TeamSession, row: TeamRow, position: Int) {
        // What was opened stays good, as the records only pass when they go on from the ones it went by.
        val fresh = TeamSession(session.id, session.saved.copy(stops = emptyList()))
        fresh.rename(row, position)
        fresh.reported.addAll(session.reported)
        if (!guarded(session) { fresh.keys = store.keys(account, session.id) ?: TeamKeys() }) return
        try {
            session.open(store, account)
        } catch (e: TeamStoreException) {
            // Records that are lost left their last one with the keys.
            log("What is kept of a team is out of reach: ${e.message}")
        }
        val sync = TeamSync(account, fresh, api, store, server, nowMs, row.isRestoring, former = session)
        var found: TeamStopException? = null
        val outcome = try {
            sync.run(emptySet(), onProgress = {})
        } catch (e: TeamStopException) {
            found = e
            null
        } catch (e: TeamStoreException) {
            log("What is kept of a team is out of reach: ${e.message}")
            session.trouble = damage()
            return
        } finally {
            // Any key that came meanwhile is on the disk already.
            if (session.isOpen) session.keys = fresh.keys
        }
        when (outcome) {
            is TeamSync.Outcome.Out -> guarded(session) { clear(session, outcome.ending) }
            // There is nothing yet to check it against.
            TeamSync.Outcome.Behind ->
                session.saved = session.saved.copy(view = session.saved.view.copy(isRestoring = row.isRestoring))
            TeamSync.Outcome.Read -> {
                // A project that does not pass, or was not there to be checked, holds up neither the team nor the others.
                fresh.saved = fresh.saved.copy(stops = session.saved.stops.filter { sync.leftAsItWas(it.project) })
                for (e in sync.stopped) stop(fresh, e)
                fresh.isOpen = true
                sessions[session.id] = fresh
                guarded(fresh) {
                    for (project in session.projects.keys) fresh.keepRecords(session, project)
                    // Records of projects that could not be read before, and are not there any more.
                    for (name in store.names(account, fresh.id)) {
                        val project = name.removePrefix(TeamSession.PROJECT_RECORDS)
                        if (project != name && project !in fresh.projects) store.delete(account, fresh.id, name)
                    }
                    fresh.save(store, account)
                }
                report(fresh)
            }
            null -> {
                session.saved = session.saved.copy(stops = session.saved.stops.map { it.copy(isConfirmed = true) })
                for (e in sync.stopped + found!!) stop(session, e)
                if (session.isOpen && !session.isStateLost) guardedSave(session)
                report(session)
            }
        }
    }

    /** A team that the server's list, [rows], does not have any more. */
    private suspend fun leave(session: TeamSession, rows: List<TeamRow>) {
        if (!finishClearing(session) || session.saved.view.ending?.isOfAccount == true) return
        if (!guarded(session) { session.open(store, account) }) return
        // The list and the team itself have to agree.
        try {
            api.chain(TeamPlace(session.id), session.ledger?.size ?: 0)
            return
        } catch (e: TeamCallException.Refused) {
            if (!e.isNotThere) return
        }
        val isOwners = session.ledger?.state?.owner == me && session.device != null
        // A server that is being put back does not know yet who came after the backup.
        val isRestoring = rows.any { it.isRestoring } || api.isRestoring()
        if (isRestoring) session.saved = session.saved.copy(missingAtMs = nowMs())
        // It takes changes again before the last team is back, and cannot say so of one that it does not have.
        val isAwaited = isRestoring || (!isOwners && session.saved.missingAtMs?.let { nowMs() - it < RESTORE_MS } == true)
        session.saved = session.saved.copy(view = session.saved.view.copy(isRestoring = isAwaited))
        if (isAwaited) {
            if (!session.isStateLost) guardedSave(session)
            return
        }
        // Nobody can take the owner out, and a phone of the owner may hold the only keys there are.
        if (isOwners) {
            if (session.saved.stops.none { it.project == null }) {
                stop(
                    session,
                    TeamStopException(TeamSync.TEAM_MISSING, isAlarm = false, isAnotherRecord = true, head = session.ledger?.head),
                )
            }
            if (!session.isStateLost) guardedSave(session)
            return
        }
        guarded(session) { clear(session, TeamEnding.REMOVED) }
    }

    /** Clears the keys and the content of a team, and says that it is over only once they are gone. */
    private fun clear(session: TeamSession, ending: TeamEnding) {
        val view = session.saved.view
        val left = SavedTeam(position = session.saved.position, view = TeamView(view.id, view.name), clearing = ending)
        session.saved = left
        session.keys = TeamKeys()
        session.ledger = null
        session.projects.clear()
        session.written.clear()
        session.unopened.clear()
        session.isOpen = true
        session.isStateLost = false
        // A full disk may not take the note, and is no reason to keep the keys.
        val note = runCatching { session.saveState(store, account) }
        store.deleteKeys(account, session.id)
        note.getOrThrow()
        for (name in store.names(account, session.id)) if (name != TeamSession.STATE) store.delete(account, session.id, name)
        session.saved = left.copy(clearing = null, view = left.view.copy(ending = ending))
        session.saveState(store, account)
    }

    /** Tells whoever runs the server what did not pass. It is told again later when that fails. */
    private suspend fun report(session: TeamSession) {
        val alarms = session.saved.alarms.ifEmpty { return }
        for (alarm in alarms) {
            try {
                api.reportAlarm(session.id, alarm.reason, alarm.project, alarm.head?.toHead())
            } catch (e: TeamCallException) {
                // A server that will not have it will not have it later either.
                if (e !is TeamCallException.Refused || e.isTooOften) break
            }
            session.reported.add(alarm)
            session.saved = session.saved.copy(alarms = session.saved.alarms - alarm)
        }
        if (!session.isStateLost && guarded(session) { session.open(store, account) }) guardedSave(session)
    }

    companion object {
        const val STATE_DAMAGED: String = "state_damaged"

        /** For how long after a restore a team may still come back. */
        private const val RESTORE_MS = 7 * 24 * 60 * 60_000L
    }
}
