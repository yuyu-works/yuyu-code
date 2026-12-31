package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.ProjectAnchor
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.WrittenRecord
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.atomic.AtomicInteger

/** Why a request about a team brought nothing to go by. */
sealed class TeamCallException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /**
     * No answer, or one that is not the team service's own. Gateways, maintenance pages and the
     * sign-in pages of a network answer with the same statuses, so this says nothing about a team.
     */
    class Unreachable(val status: Int? = null, cause: Throwable? = null) :
        TeamCallException("No answer from the team service" + status?.let { " (HTTP $it)" }.orEmpty(), cause)

    /** Nobody is signed in, or the server no longer takes the sign-in. */
    class SignInNeeded : TeamCallException("The team service wants a new sign-in")

    /** The service answered, but the request needs a newer app. */
    class UpdateRequired : TeamCallException("The team service requires an update")

    /** The team service itself said no, for the reason [code] names. */
    class Refused(
        val status: Int,
        val code: String,
        val retryAfterMs: Long? = null,
        internal val projectIds: List<String> = emptyList(),
    ) : TeamCallException("The team service refused: $code (HTTP $status)") {
        /** What the request was about is not there, or not for this account. */
        val isNotThere: Boolean
            get() = (status == 403 || status == 404) && code != DEVICE_NOT_ALLOWED && code != REAUTH_REQUIRED

        val isRestoring: Boolean get() = status == 409 && code == RESTORING

        /** The same can be asked for again later. */
        val isTooOften: Boolean get() = status == 429
    }

    /** One reading has asked for as much as it may. */
    class Spent : TeamCallException("Enough was asked of the team service for now")

    /** Whether the service was only asked enough for now. It is there, and said nothing about a team. */
    val isEnough: Boolean get() = this is Spent || (this is Refused && isTooOften)

    companion object {
        const val DEVICE_NOT_ALLOWED: String = "device_not_allowed"

        /** It takes a sign-in of just now, and not only one that still counts. */
        const val REAUTH_REQUIRED: String = "reauth_required"

        /** Whoever owns a team has another way to take out their devices. */
        const val OWNER_DEVICE: String = "owner_device"
        const val NOT_INITIALIZED: String = "not_initialized"

        /** Something was there first, or is over. */
        const val CONFLICT: String = "team_conflict"
        const val RESTORING: String = "restore_replay_mode"
        const val QUOTA_EXCEEDED: String = "quota_exceeded"

        /** A record was filed since the one that the new one follows. */
        const val CHAIN_CONFLICT: String = "chain_conflict"

        /** Somebody or some device is on the way out, and the keys have to change before anything else. */
        const val REKEY_PENDING: String = "rekey_pending"
    }
}

/** Runs [block] a second time when the service only asks for a moment. */
internal suspend fun <T> unlessBusy(block: suspend () -> T): T = try {
    block()
} catch (e: TeamCallException.Refused) {
    delay(e.retryAfterMs?.takeIf { e.isTooOften && it <= MAX_MOMENT_MS } ?: throw e)
    block()
}

private const val MAX_MOMENT_MS = 5_000L

/** Runs [block], which signs what follows the last record, and once more when another one came first. */
internal suspend fun signing(block: suspend () -> Unit) {
    repeat(2) {
        try {
            return block()
        } catch (e: TeamCallException.Refused) {
            if (e.code != TeamCallException.CHAIN_CONFLICT) throw e
        }
    }
    throw TeamTroubleException(TeamTrouble.CHANGED)
}

/** Whose sign-in a request carries. */
interface TeamSignIn {
    /** Whether this account is signed in, which a renewal that failed on the way does not change. */
    val isSignedIn: Boolean

    /** A new login, even to the same account, invalidates a pending team departure. */
    val session: YuyuAccount.Session?

    /** A token to call with, one other than [refused], or null when there is none now. */
    suspend fun token(refused: String? = null): String?
}

/** A team, or one of its projects, as the service addresses it. */
internal data class TeamPlace(val team: String, val project: String? = null) {
    init {
        require(TeamIds.isCanonical(team) && (project == null || TeamIds.isCanonical(project))) { "Not an id of the team service" }
    }

    val path: String get() = "/teams/$team" + project?.let { "/projects/$it" }.orEmpty()
}

internal data class TeamRow(val id: String, val name: String, val role: String, val isRestoring: Boolean)

internal data class MemberRow(
    val accountId: String,
    val name: String?,
    val isSuspended: Boolean,
    val isRemoved: Boolean,
    val active: Boolean,
)

internal data class ProjectRow(val id: String, val code: String, val role: String)

internal data class DeviceRow(
    val deviceId: String,
    val name: String?,
    val model: String?,
    val account: String?,
    val kind: Long?,
    val revoked: Boolean,
)

internal class CommitRow(val seq: Long, val record: SignedRecord, val receipt: ByteArray)

internal class ChainPage(val head: ChainHead, val commits: List<CommitRow>, val hasMore: Boolean)

internal class EnvelopeRow(val epoch: Long, val sealed: ByteArray)

internal class EnvelopePage(val envelopes: List<EnvelopeRow>, val nextEpoch: Long?)

internal class ObjectAnswer(
    val version: Long,
    val record: SignedRecord,
    val ciphertext: ByteArray,
    val wraps: List<SignedRecord>,
)

internal data class ResourceRow(val id: String, val kind: Int, val version: Long)

internal class DeviceRequestRow(
    val requestId: String,
    val record: SignedRecord,
    val name: String?,
    val expiresAtMs: Long,
)

/** An invitation that nobody was let in with so far. */
internal data class InviteRow(
    val id: String,
    val inviterName: String?,
    /** Whom it is for, or null when anybody can take it up. */
    val accountId: String?,
    /** Who took it up. */
    val claimedBy: String?,
    val project: String?,
    val expiresAtMs: Long,
)

/** What an invitation is to, by the server's word alone. */
internal class InviteDetails(
    /** The server that the team is on, by the id it gives itself. */
    val instance: String,
    val team: String,
    val name: String,
    val inviter: String,
    val inviterName: String?,
    val project: String?,
    /** Whether anybody can take it up, and somebody who manages the team has to agree after that. */
    val isOpen: Boolean,
    val expiresAtMs: Long,
)

/** An invitation that was taken up. */
internal class ClaimAnswer(
    val team: String,
    val invite: String,
    /** Whether the account is in the team from now on. Otherwise that takes somebody who manages it. */
    val isIn: Boolean,
)

/** A key sealed for one device, with the generation when it is not the one that a record brings. */
internal class SealedKey(val deviceId: String, val sealed: ByteArray, val epoch: Long? = null)

internal fun WrittenRecord.sealed(): List<SealedKey> =
    envelopes.map { (device, sealed) -> SealedKey(TeamIds.textOfHex(device), sealed) }

/** Why the server asks for a new key, and how the records of the team and of a project number that somebody is out for that. */
internal enum class KeyReason(val code: String, val inTeam: Int? = null, val inProject: Int? = null) {
    REMOVED("member_removed", inTeam = 1, inProject = 2),
    SUSPENDED("member_suspended", inTeam = 2, inProject = 2),
    DISABLED("account_disabled", inTeam = 3, inProject = 3),
    ERASED("account_erased", inTeam = 4, inProject = 4),
    REMOVED_FROM_PROJECT("project_member_removed", inProject = 1),
    DEVICE_REVOKED("device_revoked"),
    COMPANY_KEY_CHANGED("company_key_rotated"),
    KEY_WORN_OUT("wrap_limit"),
    RESTORED("restore"),
}

/** Something that the server did already, and that a device in the team has yet to sign with a new key. */
internal class KeyTask(
    val id: String,
    /** The project whose key it is, or null for the team's. */
    val project: String?,
    /** Null for one that this app does not know. */
    val reason: KeyReason?,
    /** Who is out, or whose device is. */
    val account: String?,
    val device: String?,
    /** The last record of each project in which they signed something. */
    val anchors: List<ProjectAnchor>,
    val createdAtMs: Long,
)

/** What an approved device put in to compare digits, or to show that it read a code. */
internal class CheckRow(
    val deviceId: String,
    val name: String?,
    val nonce: ByteArray,
    val expiresAtMs: Long,
    val isOver: Boolean,
)

/** All there is about one request to be let in. */
internal class DeviceRequestAnswer(
    val record: SignedRecord,
    /** Only a known status can settle an application or its withdrawal. */
    val status: String,
    val expiresAtMs: Long,
    val revealed: ByteArray?,
    val checks: List<CheckRow>,
    val declinedBy: String?,
    val declinedByName: String?,
) {
    /** All that changes about it while it waits, to tell whether there is something new. */
    val mark: List<String?>
        get() = listOf(status, revealed?.let(TeamBytes::encode)) +
            checks.flatMap { listOf(it.deviceId, TeamBytes.encode(it.nonce), it.isOver.toString()) }

    companion object {
        const val PENDING = "pending"
        const val APPROVED = "approved"
        const val DECLINED = "declined"
        const val WITHDRAWN = "withdrawn"
        const val EXPIRED = "expired"
        val statuses = setOf(PENDING, APPROVED, DECLINED, WITHDRAWN, EXPIRED)
    }
}

/** Reads and writes share the login's limit. Sensitive writes must be prepared again after a wait. */
internal class TeamRequestWindow(val nowMs: () -> Long = System::currentTimeMillis) {
    private val recent = ArrayDeque<Long>()
    private val retryAt = mutableMapOf<String, Long>()

    // A directory can outlive a login. Share its rate limits, but not its update notices.
    // The empty scope is the team list. Invitations without a team ID use their existing digest.
    private val updates = mutableSetOf<String>()
    private var updateLogin: YuyuAccount.Session? = null

    fun updateRequired(scope: String, login: YuyuAccount.Session?) = synchronized(recent) {
        updateLogin === login && ("" in updates || scope in updates)
    }

    fun requireUpdate(scope: String, login: YuyuAccount.Session?, signIn: TeamSignIn): Nothing {
        synchronized(recent) {
            // A late response cannot replace the current login's decision.
            if (login === signIn.session && login?.isCurrent != false) {
                if (updateLogin !== login) updates.clear()
                updateLogin = login
                updates.add(scope)
            }
        }
        throw TeamCallException.UpdateRequired()
    }

    fun record() = synchronized(recent) {
        if (recent.size == REQUESTS_PER_MINUTE) recent.removeFirst()
        recent.addLast(nowMs())
    }

    fun retryAfter(operation: String, header: String?, fallbackMs: Long?): Long? = synchronized(recent) {
        val now = nowMs()
        val seconds = header?.toLongOrNull()
        val until = when {
            seconds != null && seconds >= 0 -> now + seconds.coerceAtMost((Long.MAX_VALUE - now) / 1000L) * 1000L
            header != null -> runCatching {
                ZonedDateTime.parse(header, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli()
            }.getOrNull()
            else -> null
        }
        val deadline = until ?: fallbackMs?.let { now + it } ?: return@synchronized null
        retryAt.entries.removeAll { it.value <= now }
        if (deadline > now) retryAt[operation] = maxOf(retryAt[operation] ?: 0L, deadline)
        (deadline - now).coerceAtLeast(0L)
    }

    fun checkLimit(operation: String) = synchronized(recent) {
        val remaining = (retryAt[operation] ?: return@synchronized) - nowMs()
        if (remaining > 0) throw TeamCallException.Refused(429, "rate_limited", remaining)
        retryAt.remove(operation)
        Unit
    }

    fun beforeWrite(requests: Int = 1) = synchronized(recent) {
        val now = nowMs()
        if (recent.count { now - it < 60_000L } + requests > REQUESTS_PER_MINUTE) {
            throw TeamCallException.Spent()
        }
    }

    private companion object {
        const val REQUESTS_PER_MINUTE = 120
    }
}

/**
 * The team service of one server, for one account. Reads only what this app needs, and takes an
 * answer for the service's own only when it has the service's form: a list that is missing is no
 * empty list, and a refusal without a reason is somebody else's.
 */
internal class TeamApi(
    val origin: String,
    private val fetcher: AccountHttpFetcher,
    private val signIn: TeamSignIn,
    /** How many requests may still go out. Null for as many as it takes. */
    private val left: AtomicInteger? = null,
    private val window: TeamRequestWindow = TeamRequestWindow(),
    private val departureLogin: YuyuAccount.Session? = null,
) {
    private val base = origin.trimEnd('/') + "/api/v1"

    val currentLogin get() = signIn.session
    val requestsLeft: Int? get() = left?.get()

    fun updateRequired(team: String = "") = window.updateRequired(team, currentLogin)

    fun beforeDelivery(login: YuyuAccount.Session, requests: Int = 1) {
        window.beforeWrite(requests)
        if (!isCurrent(login)) throw TeamCallException.Spent()
    }

    /**
     * The same service for one reading of all teams. It stops short of the 120 requests that a sign-in has in a
     * minute for all parts of the app, and ends with [TeamCallException.Spent] from there on.
     */
    fun forOneReading() = TeamApi(origin, fetcher, signIn, AtomicInteger(ONE_READING), window)

    /** Include every page of the departure checks in the remaining login budget. */
    fun forDeparture(login: YuyuAccount.Session) = TeamApi(origin, fetcher, signIn, window = window, departureLogin = login)

    /** The teams this account is an active member of. */
    suspend fun teams(): List<TeamRow> = get("/teams") { answer ->
        answer.rows("teams").map { row ->
            TeamRow(
                id = row.id("id"),
                // One team with an odd name must not hide the others.
                name = InstanceDiscovery.sanitizeDisplayName(row.text("name")).orEmpty(),
                role = row.text("role"),
                isRestoring = (row["restoreReplayMode"] as? JsonPrimitive)?.booleanOrNull == true,
            )
        }
    }

    /**
     * Whether the server is being put back from a backup. It refuses all changes meanwhile, so it is asked
     * for a team without a name, of which nothing comes at any other time either.
     */
    suspend fun isRestoring(): Boolean {
        val status = try {
            call("/teams", "POST", JsonObject(emptyMap())) { }
            null
        } catch (e: TeamCallException.Refused) {
            if (e.code == TeamCallException.RESTORING) return true
            if (e.status == 400) return false
            if (e.isTooOften) throw e
            e.status
        }
        // Any other answer is one to something else.
        throw TeamCallException.Unreachable(status)
    }

    suspend fun members(team: String): List<MemberRow> = get("${TeamPlace(team).path}/members") { answer ->
        answer.rows("members").map { row ->
            val status = row.text("status")
            MemberRow(
                accountId = row.id("accountId"),
                name = row.name("displayName"),
                isSuspended = status == "suspended" || row.textOrNull("accountStatus") == "disabled",
                isRemoved = status == "removed",
                active = status == "active" && (row["accountStatus"] == null || row.textOrNull("accountStatus") == "active"),
            )
        }
    }

    suspend fun projects(team: String): List<ProjectRow> = get("${TeamPlace(team).path}/projects") { answer ->
        answer.rows("projects").map { row -> ProjectRow(id = row.id("id"), code = row.text("code"), role = row.text("role")) }
    }

    suspend fun projectMembers(team: String, project: String): Map<String, String> =
        get("${TeamPlace(team, project).path}/members") { answer ->
            val members = mutableMapOf<String, String>()
            for (row in answer.rows("members")) {
                val role = row.text("role")
                if (role != "lead" && role != "member") throw NotTheServiceException()
                if (members.put(row.id("accountId"), role) != null) throw NotTheServiceException()
            }
            members
        }

    suspend fun previewLeave(team: String): TeamLeave.Confirmation {
        val login = signIn.session ?: throw TeamCallException.SignInNeeded()
        val started = window.nowMs()
        return leaveCall(team, "preview", login, body = { JsonObject(emptyMap()) }) { answer ->
            if (answer["projects"] !is JsonArray) throw NotTheServiceException()
            val seen = HashSet<String>()
            val projects = answer.rows("projects").map { row ->
                val id = row.id("id")
                val code = row.text("code")
                val role = row.text("role")
                val count = row.number("memberCount")
                val empty = (row["willEmpty"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
                    ?: throw NotTheServiceException()
                if (!seen.add(id) || code != row.name("code") || role !in setOf("lead", "member") ||
                    count < 1 || empty != (count == 1L)
                ) throw NotTheServiceException()
                TeamLeave.Project(id, code, role, count, empty)
            }
            val token = answer.text("scopeToken").takeIf { it.isNotBlank() } ?: throw NotTheServiceException()
            checkLogin(login)
            TeamLeave.Confirmation(team, null, projects, LeaveScope(login, token, started, window.nowMs))
        }
    }

    suspend fun confirmLeave(team: String, account: String, scope: LeaveScope, recordIntent: () -> Unit) {
        leaveCall(team, "confirm", scope.login, body = {
            val token = scope.take()
            recordIntent()
            checkLogin(scope.login)
            scope.checkCurrent()
            buildJsonObject { put("scopeToken", JsonPrimitive(token)) }
        }) { answer ->
            if (answer.id("accountId") != account || answer.text("status") != "removed") throw NotTheServiceException()
        }
    }

    fun isCurrent(login: YuyuAccount.Session): Boolean = login.isCurrent && login === signIn.session

    private fun checkLogin(login: YuyuAccount.Session) {
        if (!signIn.isSignedIn) throw TeamCallException.SignInNeeded()
        if (!isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
    }

    private suspend fun <T> leaveCall(
        team: String,
        action: String,
        login: YuyuAccount.Session,
        body: () -> JsonObject,
        read: (JsonObject) -> T,
    ): T {
        checkLogin(login)
        if (updateRequired(team)) throw TeamCallException.UpdateRequired()
        window.beforeWrite()
        val operation = "${TeamPlace(team).path}/leave"
        try {
            window.checkLimit(operation)
        } catch (_: TeamCallException.Refused) {
            throw TeamCallException.Spent()
        }
        val access = signIn.token() ?: throw noToken()
        currentCoroutineContext().ensureActive()
        checkLogin(login)
        val response = send("${TeamPlace(team).path}/leave/$action", "POST", body(), emptyMap(), access)
        val answer = response.answer(team, login)
        // Do not include arbitrary response text (including an echoed scope token) in exceptions or logs.
        val code = answer?.textOrNull("error")
        if (response.statusCode == 409 && code == LEAVE_SCOPE_UNAVAILABLE) {
            if (!isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
            throw TeamCallException.Refused(409, LEAVE_SCOPE_UNAVAILABLE)
        }
        if (response.statusCode == 409 && code == "last_lead") {
            if (!isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
            val listed = (answer["projectIds"] as? JsonArray).orEmpty()
            val ids = listed.mapNotNull { value ->
                (value as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(TeamIds::isCanonical)
            }.distinct()
            // A partial list could make a handoff look complete.
            throw TeamCallException.Refused(409, code, projectIds = ids.takeIf { it.size == listed.size }.orEmpty())
        }
        when (response.statusCode) {
            200 -> return readAnswer(response, answer, read)
            401 -> {
                // An old refusal must not mark the new login as needing a sign-in.
                if (!isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
                throw TeamCallException.SignInNeeded()
            }
            // A gateway can return a well-formed error. Only a known refusal settles a pending exit.
            403 -> throw TeamTroubleException(
                when (code) {
                    TeamCallException.REAUTH_REQUIRED -> TeamTrouble.SIGN_IN_AGAIN
                    "forbidden", TeamCallException.DEVICE_NOT_ALLOWED -> TeamTrouble.NOT_ALLOWED
                    else -> throw TeamCallException.Unreachable(403)
                },
            )
            409 -> throw TeamTroubleException(
                when (code) {
                    "leave_scope_changed" -> TeamTrouble.CHANGED
                    "team_owner" -> TeamTrouble.TEAM_OWNER
                    TeamCallException.RESTORING -> TeamTrouble.RESTORING
                    else -> throw TeamCallException.Unreachable(409)
                },
            )
            429 -> {
                window.retryAfter(operation, response.retryAfterHeader, retryAfterMs(response, answer) ?: 60_000L)
                throw TeamCallException.Spent()
            }
            else -> throw TeamCallException.Unreachable(response.statusCode)
        }
    }

    suspend fun leaveProject(team: String, project: String, account: String) {
        call("${TeamPlace(team, project).path}/leave", "POST", JsonObject(emptyMap())) { answer ->
            if (answer.id("accountId") != account) throw NotTheServiceException()
        }
    }

    suspend fun devices(team: String): List<DeviceRow> = get("${TeamPlace(team).path}/devices") { answer ->
        answer.rows("devices").map { row ->
            DeviceRow(
                deviceId = row.id("deviceId"),
                name = row.name("deviceName"),
                model = row.name("deviceModel"),
                account = row.textOrNull("accountId"),
                kind = (row["kind"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull,
                revoked = listOf("revokedSeq", "revokedAt").any { row[it] != null && row[it] !is JsonNull },
            )
        }
    }

    /** The devices waiting to be let in, as far as this account may see them. */
    suspend fun deviceRequests(team: String): List<DeviceRequestRow> =
        get("${TeamPlace(team).path}/devices/requests") { answer ->
            answer.rows("requests").map { row ->
                DeviceRequestRow(
                    requestId = row.id("requestId"),
                    record = SignedRecord(row.bytes("body"), row.bytes("signature", 64)),
                    name = row.name("displayName"),
                    expiresAtMs = row.time("expiresAt"),
                )
            }
        }

    /** Files a request to be let in, and gives the time until which it waits. */
    suspend fun ask(team: String, record: SignedRecord, model: String?): Long {
        suspend fun file(model: String?): Long {
            val body = buildJsonObject {
                put("body", JsonPrimitive(TeamBytes.encode(record.body)))
                put("signature", JsonPrimitive(TeamBytes.encode(record.signature)))
                model?.let { put("deviceModel", JsonPrimitive(it)) }
            }
            return call("${TeamPlace(team).path}/devices/requests", "POST", body) { it.time("expiresAt") }
        }
        return try {
            file(model)
        } catch (e: TeamCallException.Refused) {
            // An older service does not know about models.
            if (model == null || e.status != 400) throw e
            file(null)
        }
    }

    suspend fun request(team: String, id: String): DeviceRequestAnswer = get(requestPath(team, id)) { answer ->
        DeviceRequestAnswer(
            record = SignedRecord(answer.bytes("body"), answer.bytes("signature", 64)),
            status = answer.text("status").takeIf { it in DeviceRequestAnswer.statuses } ?: throw NotTheServiceException(),
            expiresAtMs = answer.time("expiresAt"),
            revealed = answer["revealedNonce"]?.takeUnless { it is JsonNull }?.let { answer.bytes("revealedNonce", 16) },
            checks = answer.rows("challenges").map { row ->
                CheckRow(
                    deviceId = row.id("approverDeviceId"),
                    name = row.name("approverDisplayName"),
                    nonce = row.bytes("nonce", 16),
                    expiresAtMs = row.time("expiresAt"),
                    isOver = (row["expired"] as? JsonPrimitive)?.booleanOrNull ?: throw NotTheServiceException(),
                )
            },
            declinedBy = answer.textOrNull("declinedBy"),
            declinedByName = answer.name("declinedByDisplayName"),
        )
    }

    /** Takes back a request of this account. */
    suspend fun withdraw(team: String, id: String) = call(requestPath(team, id), "DELETE", null) { }

    /** Gives away what the digits of a request depend on. The service takes that once. */
    suspend fun reveal(team: String, id: String, nonce: ByteArray) {
        val body = buildJsonObject { put("nonce", JsonPrimitive(TeamBytes.encode(nonce))) }
        call("${requestPath(team, id)}/reveal", "POST", body) { }
    }

    private fun requestPath(team: String, id: String): String {
        require(TeamIds.isCanonical(id)) { "Not an id of the team service" }
        return "${TeamPlace(team).path}/devices/requests/$id"
    }

    // For who was invited. The token is as good as the invitation, so it goes to the server it is for and nowhere else.

    /** What the invitation with [token] is to, which leaves it as it is. */
    // The preview has no team ID yet. Isolate it without keeping the invitation itself.
    private fun inviteScope(token: String) =
        TeamBytes.encode(java.security.MessageDigest.getInstance("SHA-256").digest(token.toByteArray()))

    suspend fun invitation(token: String): InviteDetails = call("$INVITES/preview", "POST", tokenBody(token), scope = inviteScope(token)) { answer ->
        InviteDetails(
            instance = answer.text("instanceId"),
            team = answer.id("teamId"),
            name = answer.name("name").orEmpty(),
            inviter = answer.id("inviterId"),
            inviterName = answer.name("inviterDisplayName"),
            project = answer.name("projectCode")?.takeIf { it.isNotBlank() },
            isOpen = (answer["requiresConfirmation"] as? JsonPrimitive)?.booleanOrNull ?: throw NotTheServiceException(),
            expiresAtMs = answer.time("expiresAt"),
        )
    }

    /** The records of the team that the invitation with [token] is to, as [chain] gives them to its members. */
    suspend fun invitedChain(token: String, from: Long, team: String = inviteScope(token)): ChainPage {
        val body = buildJsonObject {
            put("token", JsonPrimitive(token))
            put("fromSeq", JsonPrimitive(from))
        }
        return call("$INVITES/chain", "POST", body, scope = team) { it.chainPage() }
    }

    /** Takes up the invitation with [token], which works once. */
    suspend fun claim(token: String, team: String = inviteScope(token)): ClaimAnswer = call("$INVITES/claim", "POST", tokenBody(token), scope = team) { answer ->
        val isIn = when (answer.text("status")) {
            "active" -> true
            "pending" -> false
            else -> throw NotTheServiceException()
        }
        ClaimAnswer(answer.id("teamId"), answer.id("inviteId"), isIn)
    }

    /** Turns down the invitation with [token], which nobody can take up after that. */
    suspend fun declineInvite(token: String, team: String = inviteScope(token)) =
        call("$INVITES/decline", "POST", tokenBody(token), scope = team) { }

    private fun tokenBody(token: String) = buildJsonObject { put("token", JsonPrimitive(token)) }

    // For who lets others in.

    /** The invitations that are still open. Only for who manages the team. */
    suspend fun invites(team: String): List<InviteRow> = get("${TeamPlace(team).path}/invites") { answer ->
        answer.rows("invites").map { row ->
            InviteRow(
                id = row.id("id"),
                inviterName = row.name("inviterDisplayName"),
                accountId = row.textOrNull("accountId"),
                claimedBy = row.textOrNull("claimedBy"),
                project = row.textOrNull("projectId")?.takeIf(TeamIds::isCanonical),
                expiresAtMs = row.time("expiresAt"),
            )
        }
    }

    /**
     * Puts in what the digits depend on from the side of [device], or its answer to a code, and gives
     * the time until which it counts. The service takes one from each device, and that one again.
     */
    suspend fun check(team: String, id: String, device: String, nonce: ByteArray): Long {
        val body = buildJsonObject {
            put("approverDeviceId", JsonPrimitive(device))
            put("nonce", JsonPrimitive(TeamBytes.encode(nonce)))
        }
        return call("${requestPath(team, id)}/sas", "POST", body) { it.time("expiresAt") }
    }

    /** Turns down the request of a device that this account could let in. */
    suspend fun decline(team: String, id: String) = call("${requestPath(team, id)}/decline", "POST", null) { }

    /** Files the record that lets in a device, with the keys it brings or the ones that are there already. */
    suspend fun approve(team: String, id: String, record: SignedRecord, keys: List<SealedKey>, earlier: List<SealedKey>) {
        val body = buildJsonObject {
            put("teamCommit", record.asJson())
            if (keys.isNotEmpty()) put("teamEnvelopes", keys.asJson())
            if (earlier.isNotEmpty()) put("backfillEnvelopes", earlier.asJson())
        }
        call("${requestPath(team, id)}/approve", "POST", body) { }
    }

    /** The same for [account], who took up an invitation for anybody. A project of it takes a record of its own. */
    suspend fun confirm(
        team: String,
        invite: String,
        account: String,
        record: SignedRecord,
        keys: List<SealedKey>,
        projectRecord: SignedRecord?,
        projectKeys: List<SealedKey>,
    ) {
        require(TeamIds.isCanonical(invite)) { "Not an id of the team service" }
        val body = buildJsonObject {
            put("accountId", JsonPrimitive(account))
            put("teamCommit", record.asJson())
            put("teamEnvelopes", keys.asJson())
            projectRecord?.let {
                put("projectCommit", it.asJson())
                put("projectEnvelopes", projectKeys.asJson())
            }
        }
        call("${TeamPlace(team).path}/invites/$invite/confirm", "POST", body) { }
    }

    /** Hands over keys that [sender] has. The service leaves out what is there already. */
    suspend fun handOver(place: TeamPlace, sender: String, keys: List<SealedKey>, login: YuyuAccount.Session? = null) {
        val body = buildJsonObject {
            put("senderDeviceId", JsonPrimitive(sender))
            put("envelopes", keys.asJson())
        }
        call("${place.path}/envelopes", "POST", body, login = login) {
            // A repeated submission can store zero items. An unreadable receipt cannot settle a batch.
            if (it.number("stored") > keys.size) throw NotTheServiceException()
        }
    }

    /** What waits for a record with a new key, the oldest first. */
    suspend fun keyTasks(team: String): List<KeyTask> = get("${TeamPlace(team).path}/rekey") { answer ->
        answer.rows("tasks").map { row ->
            val reason = row.text("reason")
            KeyTask(
                id = row.id("id"),
                project = row.idOrNull("projectId"),
                reason = KeyReason.entries.firstOrNull { it.code == reason },
                account = row.idOrNull("targetAccountId"),
                device = row.idOrNull("targetDeviceId"),
                anchors = if ("projectAnchors" in row) row.anchors("projectAnchors") else emptyList(),
                createdAtMs = row.time("createdAt"),
            )
        }
    }

    /** The last record of each project in which [device] signed something, as the record that takes it out has to name them. */
    suspend fun anchors(team: String, device: String): List<ProjectAnchor> {
        val body = buildJsonObject { put("deviceIds", JsonArray(listOf(JsonPrimitive(device)))) }
        return call("${TeamPlace(team).path}/chain/anchors", "POST", body) { it.anchors("anchors") }
    }

    private fun JsonObject.anchors(key: String): List<ProjectAnchor> = rows(key).map { row ->
        ProjectAnchor(TeamIds.bytes(row.id("projectId")), ChainHead(row.number("seq"), row.bytes("hash", 32)))
    }

    enum class ChainAction { ROTATE, COMPLETE_TASKS, REVOKE_DEVICE }

    /** The service counts standalone rotations per project, independently of tasks and revocations. */
    suspend fun append(
        place: TeamPlace,
        written: WrittenRecord,
        action: ChainAction,
        login: YuyuAccount.Session = currentLogin ?: throw TeamCallException.SignInNeeded(),
    ) {
        val body = buildJsonObject {
            put("commit", written.record.asJson())
            put("envelopes", written.sealed().asJson())
        }
        val scope = if (action == ChainAction.ROTATE) "rotate:${place.project.orEmpty()}" else action.name
        // The cooldown belongs to the action. Both attempts still spend the same login's budget.
        call("${place.path}/chain", "POST", body, login = login, scope = scope) { }
    }

    /**
     * Has the server shut out a device of this account, also when it is the last one. It counts there at once, and
     * for everybody else when another device in the team has signed it.
     */
    suspend fun shutOut(team: String, device: String) {
        require(TeamIds.isCanonical(device)) { "Not an id of the team service" }
        call("${TeamPlace(team).path}/devices/$device", "DELETE", null, mapOf("Yuyu-Confirm" to "last_device")) { }
    }

    /** Files keys to what is there already, wrapped again with the newest key of the place. */
    suspend fun wrap(place: TeamPlace, wraps: List<SignedRecord>) {
        val rows = wraps.map { wrap ->
            buildJsonObject {
                put("record", JsonPrimitive(TeamBytes.encode(wrap.body)))
                put("signature", JsonPrimitive(TeamBytes.encode(wrap.signature)))
            }
        }
        call("${place.path}/objects/wraps", "POST", buildJsonObject { put("wraps", JsonArray(rows)) }) { }
    }

    private fun SignedRecord.asJson() = buildJsonObject {
        put("body", JsonPrimitive(TeamBytes.encode(body)))
        put("signature", JsonPrimitive(TeamBytes.encode(signature)))
    }

    private fun List<SealedKey>.asJson() = JsonArray(
        map { key ->
            buildJsonObject {
                key.epoch?.let { put("epoch", JsonPrimitive(it)) }
                put("deviceId", JsonPrimitive(key.deviceId))
                put("envelope", JsonPrimitive(TeamBytes.encode(key.sealed)))
            }
        },
    )

    /** Signed records from number [from] on, at most a few hundred at a time. */
    suspend fun chain(place: TeamPlace, from: Long): ChainPage = get("${place.path}/chain/from/$from") { it.chainPage() }

    private fun JsonObject.chainPage(): ChainPage {
        val head = this["head"] as? JsonObject ?: throw NotTheServiceException()
        return ChainPage(
            head = ChainHead(head.number("seq"), head.bytes("hash", 32)),
            commits = rows("commits").map { row ->
                CommitRow(
                    seq = row.number("seq"),
                    record = SignedRecord(row.bytes("body"), row.bytes("signature", 64)),
                    receipt = row.bytes("receipt"),
                )
            },
            hasMore = (this["hasMore"] as? JsonPrimitive)?.booleanOrNull ?: throw NotTheServiceException(),
        )
    }

    /** The keys sealed to [device], from generation [from] on. */
    suspend fun envelopes(place: TeamPlace, device: String, from: Long): EnvelopePage {
        require(TeamIds.isCanonical(device)) { "Not an id of the team service" }
        val path = "${place.path}/devices/$device/envelopes/from/$from"
        return call(path, "GET", null, scope = place.project.orEmpty()) { answer ->
            EnvelopePage(
                envelopes = answer.rows("envelopes").map { row -> EnvelopeRow(row.number("epoch"), row.bytes("envelope")) },
                nextEpoch = answer["nextEpoch"]?.takeUnless { it is JsonNull }?.let { answer.number("nextEpoch") },
            )
        }
    }

    suspend fun resources(place: TeamPlace): List<ResourceRow> = get("${place.path}/resources") { answer ->
        answer.rows("resources").map { row ->
            ResourceRow(id = row.id("id"), kind = row.number("kind").toInt(), version = row.number("version"))
        }
    }

    /** One version of one encrypted object. */
    suspend fun item(place: TeamPlace, type: Int, id: String, version: Long): ObjectAnswer {
        require(TeamIds.isCanonical(id)) { "Not an id of the team service" }
        val at = when (type) {
            1 -> ""
            2 -> "/repositories/$id"
            3 -> "/resources/$id"
            4 -> "/activations"
            5 -> "/withdrawals"
            else -> throw IllegalArgumentException("No such kind of object: $type")
        }
        return get("${place.path}$at/versions/$version") { answer ->
            ObjectAnswer(
                version = answer.number("version"),
                record = SignedRecord(answer.bytes("header"), answer.bytes("signature", 64)),
                ciphertext = answer.bytes("ciphertext"),
                wraps = answer.rows("wraps").map { row -> SignedRecord(row.bytes("record"), row.bytes("signature", 64)) },
            )
        }
    }

    /** Leaves a note for whoever runs the team that this phone did not take what the server sent. */
    suspend fun reportAlarm(team: String, reason: String, project: String?, head: ChainHead?) {
        val body = buildJsonObject {
            put("reasonCode", JsonPrimitive(reason))
            project?.let { put("projectId", JsonPrimitive(it)) }
            head?.let {
                put("seq", JsonPrimitive(it.seq))
                put("hash", JsonPrimitive(TeamBytes.encode(it.hash)))
            }
        }
        call("${TeamPlace(team).path}/security-alarms", "POST", body) { }
    }

    private suspend fun <T> get(path: String, read: (JsonObject) -> T): T = call(path, "GET", null, read = read)

    // The caller supplies a project scope only for operations limited by project.
    private fun operationOf(path: String, method: String, scope: String): String {
        val parts = path.split('/')
        val route = parts.mapIndexed { index, part ->
            if (index > 2 && (TeamIds.isCanonical(part) || part.toLongOrNull() != null)) "_" else part
        }
        return "$scope $method ${route.joinToString("/")}"
    }

    private suspend fun <T> call(
        path: String,
        method: String,
        body: JsonObject?,
        headers: Map<String, String> = emptyMap(),
        login: YuyuAccount.Session? = departureLogin,
        scope: String = "",
        read: (JsonObject) -> T,
    ): T {
        // Project and rotation scopes only limit retries. An upgrade covers their entire team.
        val team = if (path.startsWith("/teams/")) path.removePrefix("/teams/").substringBefore('/') else scope
        val owner = currentLogin
        if (window.updateRequired(team, owner)) throw TeamCallException.UpdateRequired()
        val operation = operationOf(path, method, scope)
        window.checkLimit(operation)
        val token = signIn.token() ?: throw noToken()
        if (login != null) beforeDelivery(login)
        var response = send(path, method, body, headers, token)
        if (response.statusCode == 401) {
            val renewed = signIn.token(refused = token) ?: throw noToken()
            window.checkLimit(operation)
            if (login != null) beforeDelivery(login)
            response = send(path, method, body, headers, renewed)
        }
        // A gateway can throttle a request without returning a service error or even a body.
        if (response.statusCode == 429) {
            val header = response.retryAfterHeader
            // Older services may supply the delay only in the response body.
            val fallback = if (header == null) retryAfterMs(response, response.answer(team, owner)) else null
            throw TeamCallException.Refused(429, "rate_limited", window.retryAfter(operation, header, fallback))
        }
        val answer = response.answer(team, owner)
        if (response.statusCode in 200..299) return readAnswer(response, answer, read)
        val code = answer?.textOrNull("error")?.takeIf { ERROR_CODE.matches(it) }
        throw when {
            // Without a reason of its own, nor can one trouble tell from another, the server said nothing.
            code == null || response.statusCode >= 500 -> TeamCallException.Unreachable(response.statusCode)
            response.statusCode == 401 -> TeamCallException.SignInNeeded()
            else -> TeamCallException.Refused(response.statusCode, code, retryAfterMs(response, answer))
        }
    }

    private fun AccountHttpResponse.answer(scope: String, owner: YuyuAccount.Session?): JsonObject? = try {
        val parsed = Json.parseToJsonElement(body.toString(Charsets.UTF_8)) as? JsonObject
        // A gateway's 426 alone is not a team service decision.
        if (statusCode == 426 && parsed?.textOrNull("error") == "client_upgrade_required") {
            window.requireUpdate(scope, owner, signIn)
        }
        parsed
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun <T> readAnswer(response: AccountHttpResponse, answer: JsonObject?, read: (JsonObject) -> T): T = try {
        read(answer ?: throw NotTheServiceException())
    } catch (_: NotTheServiceException) {
        throw TeamCallException.Unreachable(response.statusCode)
    }

    private val AccountHttpResponse.retryAfterHeader: String?
        get() = headers.entries.firstOrNull { it.key.equals("Retry-After", ignoreCase = true) }?.value?.trim()

    private fun retryAfterMs(response: AccountHttpResponse, answer: JsonObject?): Long? {
        val seconds = response.retryAfterHeader?.toLongOrNull() ?: (answer?.get("retryAfter") as? JsonPrimitive)?.longOrNull
        return seconds?.takeIf { it in 0..MAX_RETRY_AFTER_S }?.times(1000)
    }

    private fun noToken(): TeamCallException =
        if (signIn.isSignedIn) TeamCallException.Unreachable() else TeamCallException.SignInNeeded()

    private suspend fun send(
        path: String,
        method: String,
        body: JsonObject?,
        headers: Map<String, String>,
        token: String,
    ): AccountHttpResponse {
        currentCoroutineContext().ensureActive()
        if (left != null && left.getAndDecrement() <= 0) throw TeamCallException.Spent()
        return try {
            fetcher.fetch(
                AccountHttpRequest(
                    url = base + path,
                    method = method,
                    headers = headers + mapOf("Accept" to "application/json", "Authorization" to "Bearer $token"),
                    body = body?.toString()?.toByteArray(Charsets.UTF_8),
                    contentType = body?.let { "application/json" },
                ),
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            throw TeamCallException.Unreachable(cause = e)
        } finally {
            window.record()
        }
    }

    /** An answer that is not in the form the team service gives. */
    private class NotTheServiceException : Exception()

    private fun JsonObject.rows(key: String): List<JsonObject> = when (val list = this[key]) {
        // An empty list can be written as null. One that is not there at all is no list.
        is JsonNull -> emptyList()
        is JsonArray -> list.map { it as? JsonObject ?: throw NotTheServiceException() }
        else -> throw NotTheServiceException()
    }

    private fun JsonObject.textOrNull(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.text(key: String): String = textOrNull(key) ?: throw NotTheServiceException()

    private fun JsonObject.id(key: String): String =
        text(key).takeIf(TeamIds::isCanonical) ?: throw NotTheServiceException()

    /** Null when there is none. */
    private fun JsonObject.idOrNull(key: String): String? = this[key]?.takeUnless { it is JsonNull }?.let { id(key) }

    /** What a person or a device is called, fit to be shown. */
    private fun JsonObject.name(key: String): String? = InstanceDiscovery.sanitizeDisplayName(textOrNull(key))

    private fun JsonObject.number(key: String): Long =
        (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull?.takeIf { it >= 0 } ?: throw NotTheServiceException()

    private fun JsonObject.bytes(key: String, size: Int? = null): ByteArray =
        TeamBytes.decode(text(key))?.takeIf { size == null || it.size == size } ?: throw NotTheServiceException()

    private fun JsonObject.time(key: String): Long = try {
        Instant.parse(text(key)).toEpochMilli()
    } catch (_: java.time.DateTimeException) {
        throw NotTheServiceException()
    }

    private companion object {
        const val INVITES = "/team-invites"
        val ERROR_CODE = Regex("[a-z][a-z0-9_]*")
        const val MAX_RETRY_AFTER_S = 24L * 60 * 60
        const val ONE_READING = 100
    }
}
