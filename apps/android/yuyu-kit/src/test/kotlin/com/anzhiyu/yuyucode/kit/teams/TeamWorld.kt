package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.teamcrypto.CborArray
import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborMap
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.CborValue
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainMember
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.Enrollment
import com.anzhiyu.yuyucode.kit.teamcrypto.EnvelopeContext
import com.anzhiyu.yuyucode.kit.teamcrypto.GeneratedDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.ObjectContext
import com.anzhiyu.yuyucode.kit.teamcrypto.ProjectAnchor
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.SealedObject
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamEnvelope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamObject
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID

/** Someone with an account. */
internal class Person(val name: String?) {
    val account: String = UUID.randomUUID().toString()
    val id: ByteArray = TeamIds.bytes(account)
    val hex: String = TeamIds.hex(account)
}

/** A computer or phone of someone, with keys of its own. */
internal class Gear(
    val person: Person,
    val kind: Int = 1,
    val model: String? = null,
    val keys: GeneratedDevice = TeamSuite.generateDevice(),
) {
    val id: ByteArray = TeamSuite.deviceId(keys.keys())
    val hex: String = TeamSuite.hexEncode(id)

    /** As a record that is number [added] would leave it. */
    fun entry(added: Long) = ChainDevice(keys.sign, keys.kem, kind, person.hex, revoked = false, added = added)
}

/**
 * A server with teams, in memory. Its records are signed and its keys sealed as real ones are, and a
 * test can have it say what it should not.
 */
internal class TeamWorld(private val mode: Int = 2) : AccountHttpFetcher {
    val instance: ByteArray = TeamSuite.hexDecode(UUID.randomUUID().toString().replace("-", ""))
    var now: Long = Instant.parse("2026-12-01T09:12:00Z").toEpochMilli()
    private val previews = mutableMapOf<String, Map<String, Set<String>>>()
    val teams = LinkedHashMap<String, WorldTeam>()

    /** Who a token stands for. */
    val tokens = HashMap<String, Person>()

    /** What was asked for, without the part all addresses share. */
    val asked = ArrayList<String>()

    /** What clients said did not pass. */
    val alarms = ArrayList<JsonObject>()

    /** Directory changes may precede the corresponding signed records. */
    var disabledAccount: String? = null
    var revokedDevice: String? = null

    /** What was sent to be written, as it came. */
    val sent = ArrayList<String>()

    /** Answers in the service's place where it gives something. */
    var instead: (path: String) -> AccountHttpResponse? = { null }

    /** Whether the service does what it is asked and its answer to that gets lost. */
    var losesAnswer: (method: String, path: String) -> Boolean = { _, _ -> false }

    /** What has to happen before the service answers. */
    var waits: suspend (method: String, path: String) -> Unit = { _, _ -> }
    var isOffline = false

    /** Whether everybody signed in too long ago for what the service wants to have confirmed that way. */
    var isSignInOld = false

    /** Whether it is being put back from a backup, and takes no changes. */
    var isRestoring = false

    /** Stands in for what it says when it is asked for a team without a name. */
    var toNoName: AccountHttpResponse? = null

    /** The keys its receipts are signed with, the one in use last. */
    private val receiptSeeds = arrayListOf(TeamSuite.randomBytes(32))

    /** What the server is now. */
    val server: TeamServer
        get() = TeamServer(instance, mode, receiptSeeds.map(TeamSuite::ed25519PublicKey))

    /** What it says it is when it is asked, or null when no answer comes. */
    var saysItIs: () -> TeamServer? = { server.takeIf { !isOffline } }

    fun changeReceiptKey() {
        receiptSeeds.add(TeamSuite.randomBytes(32))
    }

    fun receipt(message: ByteArray): ByteArray = TeamSuite.signEd25519(receiptSeeds.last(), message)

    fun team(name: String, owner: Gear, recovery: Int = 1): WorldTeam =
        WorldTeam(this, UUID.randomUUID().toString(), name, owner, mode, recovery).also { teams[it.id] = it }

    override suspend fun fetch(request: AccountHttpRequest): AccountHttpResponse = try {
        serve(request)
    } catch (e: Exception) {
        // What goes wrong in here is not to pass for a server out of reach.
        throw if (e is IOException || e is CancellationException) e else AssertionError("The server in memory failed", e)
    }

    private suspend fun serve(request: AccountHttpRequest): AccountHttpResponse {
        val path = request.url.removePrefix("$ORIGIN/api/v1")
        check(path != request.url) { "Asked somebody else: ${request.url}" }
        asked.add(path)
        if (isOffline) throw IOException("No network")
        waits(request.method, path)
        instead(path)?.let { return it }
        val person = tokens[request.headers["Authorization"]?.removePrefix("Bearer ")] ?: return refusal(401, "invalid_token")
        val answer = if (request.method == "GET") {
            read(person, path)
        } else {
            val body = request.body?.toString(Charsets.UTF_8)
            if (!path.endsWith("/leave/confirm")) body?.let(sent::add)
            write(person, request, path, body?.let { Json.parseToJsonElement(it).jsonObject })
        }
        if (losesAnswer(request.method, path)) throw IOException("The connection was lost")
        return answer
    }

    /** What a member writes. */
    private fun write(person: Person, request: AccountHttpRequest, path: String, body: JsonObject?): AccountHttpResponse {
        val method = request.method
        if (isRestoring && !path.endsWith("/security-alarms")) return toNoName ?: refusal(409, "restore_replay_mode")
        if (path == "/teams" && body!!.isEmpty()) return toNoName ?: refusal(400, "invalid_request")
        val parts = path.split('/').drop(2)
        if (path.startsWith("/team-invites/")) return invitation(person, parts.single(), body!!)
        val rest = parts.drop(1)
        val team = teams[parts[0]]?.takeIf { it.lets(person, method, rest) } ?: return refusal(404, "not_found")
        return when {
            rest == listOf("leave", "preview") -> {
                check(method == "POST" && body != null && body.isEmpty())
                val projects = team.projects.values.filter { person.account in it.people }
                fun leads(project: WorldProject, member: Person) =
                    project.records.states.lastOrNull()?.members?.get(member.hex)?.role == 1
                val lastLead = projects.filter { project ->
                    project.people.size > 1 && leads(project, person) &&
                        project.people.values.none { it != person && leads(project, it) }
                }
                if (lastLead.isNotEmpty()) return answer(409) {
                    put("error", "last_lead")
                    putJsonArray("projectIds") { lastLead.forEach { add(JsonPrimitive(it.id)) } }
                }
                val token = " scope/${UUID.randomUUID()}+== "
                previews[token] = projects.associate { it.id to it.people.keys.toSet() }
                answer {
                    put("scopeToken", token)
                    putJsonArray("projects") {
                        for (project in projects) addJsonObject {
                            put("id", project.id)
                            put("code", "P${project.id.take(4)}")
                            put("role", if (leads(project, person)) "lead" else "member")
                            put("memberCount", project.people.size)
                            put("willEmpty", project.people.size == 1)
                        }
                    }
                }
            }
            rest == listOf("leave", "confirm") -> {
                check(method == "POST" && body != null && body.keys == setOf("scopeToken"))
                val reviewed = previews.remove(body.getValue("scopeToken").jsonPrimitive.content)
                val current = team.projects.values.filter { person.account in it.people }.associate { it.id to it.people.keys }
                if (current != reviewed) return refusal(409, "leave_scope_changed")
                team.people.remove(person.account)
                team.projects.values.forEach { it.people.remove(person.account) }
                answer {
                    put("accountId", person.account)
                    put("status", "removed")
                }
            }
            rest.lastOrNull() == "leave" -> {
                check(method == "POST" && body != null && body.isEmpty() && rest.size == 3)
                team.projects.getValue(checkNotNull(rest.projectId())).people.remove(person.account)
                answer { put("accountId", person.account) }
            }
            rest == listOf("security-alarms") -> {
                alarms.add(body!!)
                answer { }
            }
            rest.take(2) == listOf("devices", "requests") -> team.write(person, method, rest.drop(2), body)
            rest.size == 2 && rest[0] == "devices" && method == "DELETE" -> team.shutOut(person, rest[1], request.headers["Yuyu-Confirm"])
            rest.firstOrNull() == "invites" && rest.last() == "confirm" -> team.confirm(person, rest[1], body!!)
            rest == listOf("chain", "anchors") -> team.readAnchors(person, body!!)
            rest.last() == "chain" -> team.append(person, rest.projectId(), body!!)
            rest.last() == "envelopes" -> team.takeKeys(person, rest.projectId(), body!!)
            rest.takeLast(2) == listOf("objects", "wraps") -> team.takeWraps(person, rest.projectId(), body!!)
            else -> error("Nothing else is written: $method $path")
        }
    }

    private fun List<String>.projectId(): String? = getOrNull(1)?.takeIf { first() == "projects" }

    private fun read(person: Person, path: String): AccountHttpResponse {
        if (path == "/teams") {
            return answer {
                putJsonArray("teams") {
                    for (team in teams.values.filter { person.account in it.people }) addJsonObject {
                        put("id", team.id)
                        put("name", team.name)
                        val state = team.records.states.lastOrNull()
                        val role = when {
                            (state?.owner ?: team.owner.person.hex) == person.hex -> "owner"
                            state?.members?.get(person.hex)?.role == 1 -> "admin"
                            else -> "member"
                        }
                        put("role", role)
                        put("restoreReplayMode", isRestoring || team.isRestoring)
                    }
                }
            }
        }
        val parts = path.split('/').drop(2)
        val team = teams[parts[0]]?.takeIf { it.lets(person, "GET", parts.drop(1)) } ?: return refusal(404, "not_found")
        when (val rest = parts.drop(1).joinToString("/")) {
            "members" -> return answer {
                putJsonArray("members") {
                    for (member in team.people.values) addJsonObject {
                        put("accountId", member.account)
                        member.name?.let { put("displayName", it) }
                        put("role", "member")
                        put("status", "active")
                        put("accountStatus", if (member.account == disabledAccount) "disabled" else "active")
                    }
                }
            }
            "projects" -> return answer {
                putJsonArray("projects") {
                    for (project in team.projects.values.filter { person.account in it.people }) addJsonObject {
                        put("id", project.id)
                        put("code", "P${project.id.take(4)}")
                        put("role", "member")
                    }
                }
            }
            "devices" -> return answer {
                putJsonArray("devices") {
                    for (gear in team.gear.values) addJsonObject {
                        put("deviceId", TeamIds.text(gear.id))
                        put("accountId", gear.person.account)
                        put("kind", gear.kind)
                        if (gear.hex == revokedDevice) put("revokedAt", timeOf(now))
                        gear.model?.let { put("deviceModel", it) }
                    }
                }
            }
            "devices/requests" -> return answer {
                putJsonArray("requests") {
                    for ((id, asking) in team.requests) if (asking.status(now) == "pending") addJsonObject {
                        put("requestId", id)
                        asking.gear.person.name?.let { put("displayName", it) }
                        put("body", TeamBytes.encode(asking.record.body))
                        put("signature", TeamBytes.encode(asking.record.signature))
                        put("expiresAt", timeOf(asking.untilMs))
                    }
                }
            }
            "invites" -> return team.readInvites(person)
            "rekey" -> return team.readTasks(person)
            else -> {
                if (rest.startsWith("devices/requests/")) return team.readRequest(person, parts[3])
                val project = if (parts.getOrNull(1) == "projects") {
                    team.projects[parts[2]]?.takeIf { person.account in it.people } ?: return refusal(404, "not_found")
                } else {
                    null
                }
                if (project != null && parts.drop(3) == listOf("members")) return answer {
                    putJsonArray("members") {
                        for (member in project.people.values) addJsonObject {
                            put("accountId", member.account)
                            val role = project.records.states.lastOrNull()?.members?.get(member.hex)?.role
                            put("role", if (role == 1) "lead" else "member")
                        }
                    }
                }
                return if (project == null) team.records.read(rest) else project.records.read(parts.drop(3).joinToString("/"))
            }
        }
    }

    companion object {
        const val ORIGIN = "https://yuyu.example"

        fun answer(status: Int = 200, build: JsonObjectBuilder.() -> Unit) =
            AccountHttpResponse(status, buildJsonObject(build).toString().toByteArray())

        fun timeOf(ms: Long): String = Instant.ofEpochMilli(ms).toString()

        /** The service's own way to say no. */
        fun refusal(status: Int, code: String) = AccountHttpResponse(status, """{"error":"$code"}""".toByteArray())

        /** The same when it was asked too often, which always says how long to wait. */
        fun tooMany(seconds: Long = 60) =
            AccountHttpResponse(429, """{"error":"rate_limited","retryAfter":$seconds}""".toByteArray(), mapOf("Retry-After" to "$seconds"))

        /** A page of records that names [head] as the last one, and gives none. */
        fun naming(head: ChainHead) = answer {
            putJsonObject("head") {
                put("seq", head.seq)
                put("hash", TeamBytes.encode(head.hash))
            }
            putJsonArray("commits") {}
            put("hasMore", false)
        }

        /** What a proxy or a maintenance page says. */
        fun foreign(status: Int) = AccountHttpResponse(status, "<html>$status</html>".toByteArray())
    }
}

/** One version of an encrypted item, with the keys to it that were wrapped again since. */
internal class WorldItem(val context: ObjectContext, var sealed: SealedObject) {
    val wraps = ArrayList<SignedRecord>()

    fun contentKey(key: ByteArray): ByteArray {
        val header = (TeamCbor.decode(sealed.body) as CborMap).entries
        return TeamObject.unwrapDek(key, TeamCbor.bytes(header[12], 12), TeamCbor.bytes(header[13], 48), TeamObject.wrapAad(context))
    }
}

/** The records, keys and items of a team, or of a project of [team]. */
internal class WorldRecords(private val world: TeamWorld, val scope: Scope, private val mode: Int, private val team: WorldRecords?) {
    class Row(val record: SignedRecord, var receipt: ByteArray)

    val rows = ArrayList<Row>()
    val states = ArrayList<ChainState>()
    val keys = HashMap<Long, ByteArray>()

    /** The keys as they were handed over, by generation and device. */
    val envelopes = HashMap<Pair<Long, String>, ByteArray>()

    /** The items by their address in the service. */
    val items = LinkedHashMap<String, WorldItem>()

    /** The newest version of each skill and prompt. */
    val resources = LinkedHashMap<String, Long>()

    val state: ChainState get() = states.last()
    val seq: Long get() = rows.size.toLong()

    /** Signs a record and adds it, with the keys it brings. */
    fun record(by: Gear, ops: List<CborValue>) {
        val before = states.lastOrNull() ?: TeamChain.initial(scope, mode)
        val (instance, group, project) = TeamSuite.scopeValues(scope)
        val record = TeamSuite.signBody(
            "commit",
            TeamCbor.fields(
                CborUint(1),
                CborUint(if (team == null) 1 else 2),
                instance,
                group,
                project,
                CborUint(seq),
                before.head?.let { CborBytes(it.hash) },
                CborBytes(by.id),
                CborArray(ops),
                team?.state?.head?.let(TeamSuite::headToCbor),
                null,
                CborUint(world.now / 1000),
            ),
            by.keys.seed,
        )
        val after = add(record)
        if (after.epoch != before.epoch) after.recipients.forEach { handOver(after.epoch, it) }
    }

    /** Applies a record and answers with a receipt, as the server would. */
    fun add(record: SignedRecord): ChainState {
        val after = TeamChain.apply(states.lastOrNull() ?: TeamChain.initial(scope, mode), record, team?.state)
        val (instance, group, project) = TeamSuite.scopeValues(scope)
        val head = after.head!!
        val receipt = TeamSuite.message(
            "receipt",
            TeamCbor.encode(TeamCbor.fields(instance, group, project, CborUint(head.seq), CborBytes(head.hash))),
        )
        rows.add(Row(record, world.receipt(receipt)))
        states.add(after)
        return after
    }

    /** The change of keys that [next], what the other steps of the record lead to, asks for. */
    fun rotation(next: ChainState): CborValue {
        val epoch = (states.lastOrNull()?.epoch ?: 0) + 1
        val key = TeamSuite.randomBytes(32).also { keys[epoch] = it }
        return TeamCbor.fields(
            CborUint(if (team == null) 8 else 27),
            CborUint(epoch),
            CborBytes(TeamSuite.keyCheck(scope, epoch, key)),
            CborBytes(TeamSuite.recipientsHash(TeamChain.recipientIds(next, team?.state ?: next))),
        )
    }

    private fun handOver(epoch: Long, device: ByteArray) {
        val hex = TeamSuite.hexEncode(device)
        val kem = (team?.state?.devices?.get(hex) ?: state.devices.getValue(hex)).kem
        val key = keys.getValue(epoch)
        val context = EnvelopeContext(scope, epoch, device, TeamSuite.keyCheck(scope, epoch, key))
        envelopes[epoch to hex] = TeamEnvelope.sealEnvelope(context, kem, key)
    }

    /** Hands [gear] every key its person had before. */
    fun handOverAll(gear: Gear) {
        val since = state.members[gear.person.hex]?.epoch ?: return
        for (epoch in since..state.epoch) handOver(epoch, gear.id)
    }

    /** Seals an item without telling anybody about it. */
    fun seal(by: Gear, type: Int, id: ByteArray, version: Long, content: CborValue): WorldItem {
        val context = ObjectContext(scope, type, id, version, state.epoch)
        val plain = TeamCbor.encode(content, allowText = true)
        return WorldItem(
            context,
            TeamObject.sealObject(context, state, team?.state, by.id, by.keys.seed, keys.getValue(state.epoch), plain),
        )
    }

    /** Announces a new version of an item in the records, and keeps the item. */
    fun publish(by: Gear, type: Int, id: ByteArray, content: CborValue) {
        val version = (state.publications[TeamChain.objectKey(type, id)]?.version ?: 0) + 1
        val item = seal(by, type, id, version, content)
        record(by, listOf(announcement(type, id, version, TeamObject.objectDigest(item.sealed.body, item.sealed.ciphertext))))
        items[address(type, TeamIds.text(id), version)] = item
    }

    fun announcement(type: Int, id: ByteArray, version: Long, digest: ByteArray): CborValue = TeamCbor.fields(
        CborUint(if (team == null) 9 else 28),
        CborUint(type.toLong()),
        CborBytes(id),
        CborUint(version),
        CborBytes(digest),
    )

    /** Puts up a new version of a skill (kind 1) or prompt (kind 2). */
    fun resource(by: Gear, id: String, name: String, text: String, kind: Long = 1, summary: String? = null): WorldItem {
        val version = (resources[id] ?: 0) + 1
        val content = TeamCbor.fields(CborUint(kind), CborText(name), CborText(text), summary?.let(::CborText))
        val item = seal(by, 3, TeamIds.bytes(id), version, content)
        items[address(3, id, version)] = item
        resources[id] = version
        return item
    }

    /** Takes versions back. Each is an id, whether it is the team's own, and a version. */
    fun withdraw(by: Gear, vararg versions: Triple<String, Boolean, Long>) {
        val rows = versions.map { (id, isTeams, version) ->
            CborArray(listOf(CborBytes(TeamIds.bytes(id)), CborUint(if (isTeams) 1 else 2), CborUint(version), CborUint(2), CborUint(2)))
        }
        publish(by, 5, scope.project ?: scope.team, TeamCbor.fields(CborArray(rows)))
    }

    /** Wraps the keys to all items again, for who only has the newest generation. */
    fun rewrap(by: Gear) {
        for (item in items.values) {
            if (item.context.epoch == state.epoch) continue
            val content = item.contentKey(keys.getValue(item.context.epoch))
            item.wraps.add(TeamObject.rewrap(item.context, state, team?.state, by.id, by.keys.seed, keys.getValue(state.epoch), content))
        }
    }

    /** Loses the records from number [seq] on, as a server does that was put back from a backup. Gives a way to bring them back. */
    fun loseFrom(seq: Int): () -> Unit {
        val lostRows = rows.drop(seq)
        val lostStates = states.drop(seq)
        while (rows.size > seq) {
            rows.removeAt(rows.lastIndex)
            states.removeAt(states.lastIndex)
        }
        return {
            rows.addAll(lostRows)
            states.addAll(lostStates)
        }
    }

    private fun address(type: Int, id: String, version: Long): String = when (type) {
        1 -> ""
        2 -> "repositories/$id/"
        3 -> "resources/$id/"
        4 -> "activations/"
        else -> "withdrawals/"
    } + "versions/$version"

    fun read(path: String): AccountHttpResponse {
        val parts = path.split('/')
        return when {
            path.startsWith("chain/from/") -> chain(parts[2].toInt())
            path == "resources" -> TeamWorld.answer {
                putJsonArray("resources") {
                    for ((resource, version) in resources) addJsonObject {
                        put("id", resource)
                        put("kind", 1)
                        put("version", version)
                    }
                }
            }
            parts.getOrNull(2) == "envelopes" -> envelopes(TeamIds.hex(parts[1]), parts[4].toLong())
            else -> items[path]?.let { item(it) } ?: TeamWorld.refusal(404, "not_found")
        }
    }

    private fun chain(from: Int): AccountHttpResponse {
        val head = states.lastOrNull()?.head ?: return TeamWorld.refusal(409, "not_initialized")
        val page = rows.drop(from).take(PAGE)
        return TeamWorld.answer {
            putJsonObject("head") {
                put("seq", head.seq)
                put("hash", TeamBytes.encode(head.hash))
            }
            putJsonArray("commits") {
                for ((index, row) in page.withIndex()) addJsonObject {
                    put("seq", from + index)
                    put("body", TeamBytes.encode(row.record.body))
                    put("signature", TeamBytes.encode(row.record.signature))
                    put("receipt", TeamBytes.encode(row.receipt))
                }
            }
            put("hasMore", from + page.size < rows.size)
        }
    }

    private fun envelopes(device: String, from: Long): AccountHttpResponse {
        val found = envelopes.filterKeys { (epoch, hex) -> hex == device && epoch >= from }.toSortedMap(compareBy { it.first }).entries.toList()
        val page = found.take(PAGE)
        return TeamWorld.answer {
            putJsonArray("envelopes") {
                for ((at, sealed) in page) addJsonObject {
                    put("epoch", at.first)
                    put("envelope", TeamBytes.encode(sealed))
                }
            }
            if (found.size > page.size) put("nextEpoch", page.last().key.first + 1)
        }
    }

    private fun item(item: WorldItem) = TeamWorld.answer {
        put("version", item.context.version)
        put("header", TeamBytes.encode(item.sealed.body))
        put("ciphertext", TeamBytes.encode(item.sealed.ciphertext))
        put("signature", TeamBytes.encode(item.sealed.signature))
        putJsonArray("wraps") {
            for (wrap in item.wraps) addJsonObject {
                put("record", TeamBytes.encode(wrap.body))
                put("signature", TeamBytes.encode(wrap.signature))
            }
        }
    }

    private companion object {
        /** Small, so that every list comes in several parts. */
        const val PAGE = 2
    }
}

internal class WorldTeam(
    val world: TeamWorld,
    val id: String,
    var name: String,
    val owner: Gear,
    mode: Int,
    recovery: Int,
) {
    val records = WorldRecords(world, Scope(world.instance, TeamIds.bytes(id)), mode, team = null)
    val projects = LinkedHashMap<String, WorldProject>()

    /** Who the server lets in, which is not always what the records say. */
    val people = linkedMapOf(owner.person.account to owner.person)
    val gear = linkedMapOf(owner.hex to owner)
    val requests = LinkedHashMap<String, Asking>()
    var isRestoring = false

    /** Whether the service is one that does not know what a device is called. */
    var isOld = false

    /** Whether it goes on naming what revoked devices put in, which it should not. */
    var namesRevoked = false

    /** Whether it tells and takes from everybody what is only for who manages the team, which it should not. */
    var isOpenToAll = false

    /** The changes of keys that wait to be signed. Until that is done nobody is let in. */
    val tasks = ArrayList<WorldTask>()

    /** Whether it goes on asking for what was done, which it should not. */
    var forgetsWhatIsDone = false

    /** What it says about the last record of a project, when somebody leaves who signed something there. */
    var anchorsAre: (ProjectAnchor) -> ProjectAnchor = { it }

    /** When a key was changed for no reason that the service knows. */
    val rotations = ArrayList<Long>()

    /** Who does not manage the team any more by the server, which the records do not say yet. */
    val demoted = HashSet<Person>()
    val invites = LinkedHashMap<String, WorldInvite>()

    /** Every key that was handed over apart from a record: where, which generation and to whom. */
    val handedOver = ArrayList<Triple<String?, Long, String>>()
    val senders = mutableMapOf<Triple<String?, Long, String>, MutableSet<String>>()

    /** Stands for the codes kept on paper: the owner's, and the company's where the team has one. */
    private val paper = List(recovery) { TeamSuite.generateDevice() }
    val codes: List<Gear> get() = paper.mapIndexed { index, keys -> Gear(Person(null), kind = if (index == 0) 3 else 5, keys = keys) }

    init {
        val devices = LinkedHashMap<String, ChainDevice>()
        devices[owner.hex] = owner.entry(0)
        for ((index, keys) in paper.withIndex()) {
            val kind = if (index == 0) 3 else 5
            devices[TeamSuite.hexEncode(TeamSuite.deviceId(keys.keys()))] = ChainDevice(keys.sign, keys.kem, kind, "", false, 0)
        }
        val next = TeamChain.initial(records.scope, mode).copy(
            recovery = recovery,
            owner = owner.person.hex,
            members = mapOf(owner.person.hex to ChainMember(1, 0, 1)),
            devices = devices,
        )
        val genesis = TeamCbor.fields(CborUint(1), CborUint(mode.toLong()), CborUint(recovery.toLong()), CborBytes(owner.person.id))
        val papers = paper.mapIndexed { index, keys ->
            TeamCbor.fields(CborUint(6), null, CborBytes(keys.sign), CborBytes(keys.kem), CborUint(if (index == 0) 3 else 5), CborUint(0))
        }
        records.record(owner, listOf(genesis, addition(owner, method = 0)) + papers + records.rotation(next))
    }

    fun addition(gear: Gear, method: Long, request: String = UUID.randomUUID().toString()): CborValue = TeamCbor.fields(
        CborUint(6),
        CborBytes(gear.person.id),
        CborBytes(gear.keys.sign),
        CborBytes(gear.keys.kem),
        CborUint(gear.kind.toLong()),
        CborUint(method),
        if (method == 0L) null else CborBytes(TeamIds.bytes(request)),
    )

    /** Brings someone in with a first device, or lets in one of who has none left. */
    fun admit(gear: Gear, by: Gear = owner) {
        val state = records.state
        val person = gear.person
        val isNew = person.hex !in state.members
        val members = if (isNew) state.members + (person.hex to ChainMember(2, records.seq, state.epoch + 1)) else state.members
        val next = state.copy(members = members, devices = state.devices + (gear.hex to gear.entry(records.seq)))
        val join = TeamCbor.fields(CborUint(2), CborBytes(person.id))
        this.gear[gear.hex] = gear
        people[person.account] = person
        records.record(by, listOfNotNull(join.takeIf { isNew }, addition(gear, method = 4)) + records.rotation(next))
        records.handOverAll(gear)
    }

    /** Lets in another device of who has [by], with the keys unless they are still to come. */
    fun add(gear: Gear, by: Gear, withKeys: Boolean = true) {
        this.gear[gear.hex] = gear
        records.record(by, listOf(addition(gear, method = 1)))
        if (withKeys) (listOf(records) + projects.values.map { it.records }).forEach { it.handOverAll(gear) }
    }

    fun revoke(gear: Gear, by: Gear = owner) {
        val state = records.state
        val next = state.copy(devices = state.devices + (gear.hex to state.devices.getValue(gear.hex).copy(revoked = true)))
        records.record(by, listOf(TeamCbor.fields(CborUint(7), CborBytes(gear.id), CborUint(1)), records.rotation(next)))
    }

    /**
     * Takes someone out in the records, for good or for now only (reasons 2 and 3). The server itself
     * still lets them in until [people] says otherwise.
     */
    fun remove(person: Person, by: Gear = owner, reason: Long = 1) {
        val state = records.state
        val theirs = gear.values.filter { it.person === person && state.devices[it.hex]?.revoked == false }
        val next = state.copy(
            members = state.members - person.hex,
            devices = state.devices + theirs.map { it.hex to state.devices.getValue(it.hex).copy(revoked = true) },
        )
        val steps = listOf(TeamCbor.fields(CborUint(3), CborBytes(person.id), CborUint(reason))) +
            theirs.map { TeamCbor.fields(CborUint(7), CborBytes(it.id), CborUint(2)) }
        records.record(by, steps + records.rotation(next))
    }

    fun promote(person: Person) =
        records.record(owner, listOf(TeamCbor.fields(CborUint(4), CborBytes(person.id), CborUint(1))))

    fun demote(person: Person) {
        val step = TeamCbor.fields(CborUint(4), CborBytes(person.id), CborUint(2))
        records.record(owner, listOf(step, records.rotation(records.state)))
    }

    /** The company makes [accepting]'s person the owner with the code it keeps on paper. */
    fun recoverTo(accepting: Gear) {
        val state = records.state
        val old = paper[0]
        val new = TeamSuite.generateDevice()
        val acceptance = TeamCbor.fields(
            CborBytes(records.scope.instance),
            CborBytes(records.scope.team),
            CborBytes(accepting.person.id),
            CborBytes(TeamSuite.deviceId(old.keys())),
            CborBytes(new.sign),
            CborBytes(new.kem),
            CborBytes(accepting.id),
            TeamSuite.headToCbor(state.head!!),
        )
        val oldHex = TeamSuite.hexEncode(TeamSuite.deviceId(old.keys()))
        val newHex = TeamSuite.hexEncode(TeamSuite.deviceId(new.keys()))
        val next = state.copy(
            devices = state.devices + (oldHex to state.devices.getValue(oldHex).copy(revoked = true)) +
                (newHex to ChainDevice(new.sign, new.kem, 3, "", false, records.seq)),
        )
        records.record(
            Gear(Person(null), kind = 5, keys = paper[1]),
            listOf(
                TeamCbor.fields(
                    CborUint(5),
                    CborBytes(accepting.person.id),
                    CborBytes(accepting.id),
                    CborBytes(TeamSuite.signBody("transfer-accept", acceptance, accepting.keys.seed).signature),
                ),
                TeamCbor.fields(CborUint(7), CborBytes(TeamSuite.deviceId(old.keys())), CborUint(4)),
                TeamCbor.fields(CborUint(6), null, CborBytes(new.sign), CborBytes(new.kem), CborUint(3), CborUint(5)),
                records.rotation(next),
            ),
        )
    }

    fun project(name: String, lead: Gear = owner): WorldProject =
        WorldProject(world, UUID.randomUUID().toString(), records, name, lead).also { projects[it.id] = it }

    /** Files the request of a device to be let in, and gives its id. */
    fun ask(gear: Gear, invite: String? = null): String {
        val id = UUID.randomUUID().toString()
        val nonce = TeamSuite.randomBytes(16)
        val enrollment = Enrollment(
            instance = world.instance,
            team = records.scope.team,
            account = gear.person.id,
            sign = gear.keys.sign,
            kem = gear.keys.kem,
            kind = gear.kind,
            commitment = TeamIdentity.nonceCommit(nonce),
            request = TeamIds.bytes(id),
            invite = invite?.let(TeamIds::bytes),
        )
        requests[id] = Asking(gear, TeamIdentity.signEnrollment(enrollment, gear.keys.seed), world.now, nonce)
        return id
    }
}

internal class WorldProject(world: TeamWorld, val id: String, private val team: WorldRecords, name: String, private val lead: Gear) {
    val records = WorldRecords(world, Scope(world.instance, team.scope.team, TeamIds.bytes(id)), team.state.mode, team)
    val people = linkedMapOf(lead.person.account to lead.person)

    init {
        val next = TeamChain.initial(records.scope, team.state.mode)
            .copy(members = mapOf(lead.person.hex to ChainMember(1, team.state.head!!.seq, 1)))
        records.record(lead, listOf(TeamCbor.fields(CborUint(21), CborBytes(lead.person.id)), records.rotation(next)))
        rename(name)
    }

    fun rename(name: String) = records.publish(lead, 1, TeamIds.bytes(id), TeamCbor.fields(CborText(name)))

    /** Gives someone a place in the project, and with [rewraps] the keys to what is in it already. */
    fun place(person: Person, isLead: Boolean = false, rewraps: Boolean = true, by: Gear = lead) {
        val state = records.state
        val since = state.members[person.hex]?.since ?: team.state.head!!.seq
        val next = state.copy(members = state.members + (person.hex to ChainMember(if (isLead) 1 else 2, since, state.epoch + 1)))
        people[person.account] = person
        val step = TeamCbor.fields(CborUint(22), CborBytes(person.id), CborUint(if (isLead) 1 else 2))
        records.record(by, listOf(step, records.rotation(next)))
        if (rewraps) records.rewrap(lead)
    }

    /** Takes someone out in the records, while the server still lets them in until [people] says otherwise. */
    fun remove(person: Person) {
        val state = records.state
        val step = TeamCbor.fields(CborUint(23), CborBytes(person.id), CborUint(1))
        records.record(lead, listOf(step, records.rotation(state.copy(members = state.members - person.hex))))
    }

    fun repository(address: String, branch: String? = null, id: String = UUID.randomUUID().toString()) =
        records.publish(lead, 2, TeamIds.bytes(id), TeamCbor.fields(CborUint(1), CborText(address), null, branch?.let(::CborText)))

    /** Switches on exactly these versions: an id, whether it is the team's own, and the item. */
    fun activate(vararg items: Triple<String, Boolean, WorldItem>) {
        val rows = items.map { (id, isTeams, item) ->
            CborArray(
                listOf(
                    CborBytes(TeamIds.bytes(id)),
                    CborUint(if (isTeams) 1 else 2),
                    CborUint(item.context.version),
                    CborBytes(TeamObject.objectDigest(item.sealed.body, item.sealed.ciphertext)),
                ),
            )
        }
        records.publish(lead, 4, TeamIds.bytes(id), TeamCbor.fields(CborArray(rows)))
    }
}

/** A sign-in that the world knows. */
internal class WorldSignIn(private val world: TeamWorld, private val person: Person) : TeamSignIn {
    override var isSignedIn = true
    override var session = YuyuAccount.Session(0)
    private var token = issue()

    private fun issue() = "token-${UUID.randomUUID()}".also { world.tokens[it] = person }

    override suspend fun token(refused: String?): String? {
        if (!isSignedIn) return null
        if (refused == token) token = issue()
        return token
    }
}

/** A keystore that can refuse to delete, as one does while the phone is in trouble. */
internal class WorldVault(private val kept: SecretStore = MemorySecretStore()) : SecretStore by kept {
    var isStuck = false
    var refusesKeyWrite = false

    override fun write(secret: ByteArray, account: String) {
        if (refusesKeyWrite) throw IllegalStateException("The keystore cannot save")
        kept.write(secret, account)
    }

    override fun delete(account: String) {
        if (isStuck) throw IllegalStateException("The keystore does not answer")
        kept.delete(account)
    }
}

/** A phone of someone. What it keeps outlives the app, which [restart] starts anew. */
internal class WorldPhone(private val world: TeamWorld, val person: Person, val folder: File) {
    var wallOffsetMs = 0L
    val gear = Gear(person, kind = 2, model = "Pixel 9")
    val secrets = WorldVault()
    val signIn = WorldSignIn(world, person)
    val store = TeamStore(folder, secrets)

    /** What the phone takes the server to be. */
    private val known: TeamServer = world.server
    var app: TeamDirectory = start()
        private set

    private fun start() = TeamDirectory(
        account = person.account,
        api = TeamApi(TeamWorld.ORIGIN, world, signIn, window = TeamRequestWindow { world.now }),
        store = TeamStore(folder, secrets),
        server = TeamServerSource(known) { world.saysItIs() },
        model = "Pixel 9",
        nowMs = { world.now + wallOffsetMs },
        elapsedMs = { world.now },
        dispatcher = Dispatchers.Unconfined,
        log = {},
    )

    fun restart() {
        app = start()
    }

    /** Gives the phone the identity it is let in to [team] with. */
    fun identify(team: WorldTeam) = store.saveKeys(person.account, team.id, TeamKeys(device = gear.keys))

    fun keys(team: WorldTeam): TeamKeys? = store.keys(person.account, team.id)

    fun files(team: WorldTeam): List<String> = store.names(person.account, team.id)

    fun file(team: WorldTeam, name: String) = File(File(File(folder, person.account), team.id), name)

    fun view(team: WorldTeam): TeamView = app.state.value.teams.single { it.id == team.id }

    suspend fun text(team: WorldTeam, resource: TeamResourceView): String? = app.text(team.id, resource)
}
