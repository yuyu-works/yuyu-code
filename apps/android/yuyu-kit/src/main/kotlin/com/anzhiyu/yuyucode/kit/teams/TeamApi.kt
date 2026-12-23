package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import kotlinx.coroutines.CancellationException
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

    /** The team service itself said no, for the reason [code] names. */
    class Refused(val status: Int, val code: String, val retryAfterMs: Long? = null) :
        TeamCallException("The team service refused: $code (HTTP $status)") {
        /** What the request was about is not there, or not for this account. */
        val isNotThere: Boolean
            get() = (status == 403 || status == 404) && code != DEVICE_NOT_ALLOWED && code != REAUTH_REQUIRED

        /** The same can be asked for again later. */
        val isTooOften: Boolean get() = status == 429
    }

    /** One reading has asked for as much as it may. */
    class Spent : TeamCallException("Enough was asked of the team service for now")

    /** Whether the service was only asked enough for now. It is there, and said nothing about a team. */
    val isEnough: Boolean get() = this is Spent || (this is Refused && isTooOften)

    companion object {
        const val DEVICE_NOT_ALLOWED: String = "device_not_allowed"
        const val REAUTH_REQUIRED: String = "reauth_required"
        const val NOT_INITIALIZED: String = "not_initialized"
        const val RESTORING: String = "restore_replay_mode"
    }
}

/** Whose sign-in a request carries. */
interface TeamSignIn {
    /** Whether this account is signed in, which a renewal that failed on the way does not change. */
    val isSignedIn: Boolean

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

internal data class MemberRow(val accountId: String, val name: String?, val isSuspended: Boolean, val isRemoved: Boolean)

internal data class ProjectRow(val id: String, val code: String, val role: String)

internal data class DeviceRow(val deviceId: String, val name: String?, val model: String?)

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

/**
 * The team service of one server, for one account. Reads only what this app needs, and takes an
 * answer for the service's own only when it has the service's form: a list that is missing is no
 * empty list, and a refusal without a reason is somebody else's.
 */
internal class TeamApi(
    private val origin: String,
    private val fetcher: AccountHttpFetcher,
    private val signIn: TeamSignIn,
    /** How many requests may still go out. Null for as many as it takes. */
    private val left: AtomicInteger? = null,
) {
    private val base = origin.trimEnd('/') + "/api/v1"

    /**
     * The same service for one reading of all teams. It stops short of the 120 requests that a sign-in has in a
     * minute for all parts of the app, and ends with [TeamCallException.Spent] from there on.
     */
    fun forOneReading() = TeamApi(origin, fetcher, signIn, AtomicInteger(ONE_READING))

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
            )
        }
    }

    suspend fun projects(team: String): List<ProjectRow> = get("${TeamPlace(team).path}/projects") { answer ->
        answer.rows("projects").map { row -> ProjectRow(id = row.id("id"), code = row.text("code"), role = row.text("role")) }
    }

    suspend fun devices(team: String): List<DeviceRow> = get("${TeamPlace(team).path}/devices") { answer ->
        answer.rows("devices").map { row ->
            DeviceRow(deviceId = row.id("deviceId"), name = row.name("deviceName"), model = row.name("deviceModel"))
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

    /** Signed records from number [from] on, at most a few hundred at a time. */
    suspend fun chain(place: TeamPlace, from: Long): ChainPage = get("${place.path}/chain/from/$from") { answer ->
        val head = answer["head"] as? JsonObject ?: throw NotTheServiceException()
        ChainPage(
            head = ChainHead(head.number("seq"), head.bytes("hash", 32)),
            commits = answer.rows("commits").map { row ->
                CommitRow(
                    seq = row.number("seq"),
                    record = SignedRecord(row.bytes("body"), row.bytes("signature", 64)),
                    receipt = row.bytes("receipt"),
                )
            },
            hasMore = (answer["hasMore"] as? JsonPrimitive)?.booleanOrNull ?: throw NotTheServiceException(),
        )
    }

    /** The keys sealed to [device], from generation [from] on. */
    suspend fun envelopes(place: TeamPlace, device: String, from: Long): EnvelopePage {
        require(TeamIds.isCanonical(device)) { "Not an id of the team service" }
        return get("${place.path}/devices/$device/envelopes/from/$from") { answer ->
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

    private suspend fun <T> get(path: String, read: (JsonObject) -> T): T = call(path, "GET", null, read)

    private suspend fun <T> call(path: String, method: String, body: JsonObject?, read: (JsonObject) -> T): T {
        var token = signIn.token() ?: throw noToken()
        var response = send(path, method, body, token)
        if (response.statusCode == 401) {
            token = signIn.token(refused = token) ?: throw noToken()
            response = send(path, method, body, token)
        }
        val answer = try {
            Json.parseToJsonElement(response.body.toString(Charsets.UTF_8)) as? JsonObject
        } catch (_: IllegalArgumentException) {
            null
        }
        if (response.statusCode in 200..299 && answer != null) {
            return try {
                read(answer)
            } catch (_: NotTheServiceException) {
                throw TeamCallException.Unreachable(response.statusCode)
            }
        }
        val code = answer?.textOrNull("error")?.takeIf { ERROR_CODE.matches(it) }
        throw when {
            // Without a reason of its own, nor can one trouble tell from another, the server said nothing.
            code == null || response.statusCode >= 500 -> TeamCallException.Unreachable(response.statusCode)
            response.statusCode == 401 -> TeamCallException.SignInNeeded()
            else -> TeamCallException.Refused(
                status = response.statusCode,
                code = code,
                retryAfterMs = response.headers.entries.firstOrNull { it.key.equals("Retry-After", ignoreCase = true) }
                    ?.value?.trim()?.toLongOrNull()?.takeIf { it in 0..MAX_RETRY_AFTER_S }?.times(1000),
            )
        }
    }

    private fun noToken(): TeamCallException =
        if (signIn.isSignedIn) TeamCallException.Unreachable() else TeamCallException.SignInNeeded()

    private suspend fun send(path: String, method: String, body: JsonObject?, token: String): AccountHttpResponse {
        if (left != null && left.getAndDecrement() <= 0) throw TeamCallException.Spent()
        return try {
            fetcher.fetch(
                AccountHttpRequest(
                    url = base + path,
                    method = method,
                    headers = mapOf("Accept" to "application/json", "Authorization" to "Bearer $token"),
                    body = body?.toString()?.toByteArray(Charsets.UTF_8),
                    contentType = body?.let { "application/json" },
                ),
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            throw TeamCallException.Unreachable(cause = e)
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
        val ERROR_CODE = Regex("[a-z][a-z0-9_]*")
        const val MAX_RETRY_AFTER_S = 24L * 60 * 60
        const val ONE_READING = 100
    }
}
