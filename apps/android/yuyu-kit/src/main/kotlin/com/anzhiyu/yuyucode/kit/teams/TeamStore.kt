package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.instance.InstanceStorageLayout
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.teamcrypto.CborArray
import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.CborValue
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.GeneratedDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.GeneralSecurityException
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Something kept about a team that is there but cannot be read, or could not be written. It says
 * nothing about the team, so nothing may be taken for missing because of it.
 */
class TeamStoreException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** This phone's keys for one team. Printing them shows how many there are and nothing else. */
internal class TeamKeys(
    /** The identity this phone was let in to the team with. */
    val device: GeneratedDevice? = null,
    val team: Map<Long, ByteArray> = emptyMap(),
    val projects: Map<String, Map<Long, ByteArray>> = emptyMap(),
    /** How far this phone has checked the team's records, for when the records themselves are lost. */
    val head: ChainHead? = null,
) {
    fun of(project: String?): Map<Long, ByteArray> = if (project == null) team else projects[project].orEmpty()

    fun with(project: String?, keys: Map<Long, ByteArray>): TeamKeys = if (project == null) {
        TeamKeys(device, team + keys, projects, head)
    } else {
        TeamKeys(device, team, projects + (project to of(project) + keys), head)
    }

    fun without(project: String): TeamKeys = TeamKeys(device, team, projects - project, head)

    fun upTo(head: ChainHead?): TeamKeys = TeamKeys(device, team, projects, head)

    override fun toString(): String =
        "TeamKeys(device=${device != null}, team=${team.size}, projects=${projects.mapValues { it.value.size }.values})"

    fun encoded(): ByteArray = TeamCbor.encode(
        TeamCbor.fields(
            CborUint(FORMAT),
            device?.let { CborBytes(it.seed) },
            device?.let { CborBytes(it.secret) },
            table(team),
            CborArray(projects.map { (project, keys) -> CborArray(listOf(CborBytes(TeamIds.bytes(project)), table(keys))) }),
            head?.let(TeamSuite::headToCbor),
        ),
    )

    companion object {
        private const val FORMAT = 1L

        private fun table(keys: Map<Long, ByteArray>): CborValue =
            CborArray(keys.toSortedMap().map { (epoch, key) -> CborArray(listOf(CborUint(epoch), CborBytes(key))) })

        private fun keysIn(table: CborValue?): Map<Long, ByteArray> = TeamCbor.list(table).associate { row ->
            val (epoch, key) = TeamCbor.list(row, 2, 2)
            TeamCbor.uint(epoch, 1) to TeamCbor.bytes(key, 32)
        }

        /** Reads what [encoded] wrote. A later format than this one is no damage, but not readable either. */
        @Throws(TeamCryptoException::class)
        fun decode(raw: ByteArray): TeamKeys {
            val kept = TeamCbor.map(TeamCbor.decode(raw), intArrayOf(0, 3, 4), intArrayOf(1, 2, 5))
            TeamCbor.uint(kept[0], FORMAT, FORMAT)
            return TeamKeys(
                device = if (1 in kept) device(TeamCbor.bytes(kept[1], 32), TeamCbor.bytes(kept[2], 32)) else null,
                team = keysIn(kept[3]),
                projects = TeamCbor.list(kept[4]).associate { row ->
                    val (project, keys) = TeamCbor.list(row, 2, 2)
                    TeamIds.text(TeamCbor.bytes(project, 16)) to keysIn(keys)
                },
                head = kept[5]?.let(TeamSuite::head),
            )
        }

        /** The identity that these private keys belong to. */
        fun device(seed: ByteArray, secret: ByteArray) =
            GeneratedDevice(seed, secret, TeamSuite.ed25519PublicKey(seed), TeamSuite.x25519PublicKey(secret))
    }
}

/**
 * What this phone keeps about the teams on one server, apart for every account and team. The keys are
 * in [secrets], which the app backs with the system's keystore. Everything else is in [directory],
 * sealed with a key from there, so that a file on its own is of no use to anybody.
 */
internal class TeamStore(private val directory: File, private val secrets: SecretStore) {
    private val fileKeys = ConcurrentHashMap<String, SecretKeySpec>()
    private val writeLock = Any()

    /** Set once the server was removed, after which nothing may appear here again. */
    @Volatile
    var isClosed = false
        private set

    /** Leaves the disk alone from now on. A write that is under way is finished when this returns. */
    fun close() = synchronized(writeLock) { isClosed = true }

    /** Whoever was signed in last, whose teams stay readable without a sign-in. */
    fun lastAccount(): String? {
        val file = File(directory, LAST_ACCOUNT)
        if (!file.exists()) return null
        return reading("whose teams they are") { file.readText() }.takeIf(TeamIds::isCanonical)
    }

    fun keepLastAccount(account: String) {
        if (lastAccount() != account) writing("whose teams they are") { replace(File(directory, LAST_ACCOUNT), account.toByteArray()) }
    }

    /** The teams something is kept of. */
    fun teams(account: String): List<String> = listed(folder(account)).filter(TeamIds::isCanonical).sorted()

    /** Null only when this phone has no keys for the team. */
    fun keys(account: String, team: String): TeamKeys? = secret(keyName(account, team), TeamKeys::decode)

    fun saveKeys(account: String, team: String, keys: TeamKeys) = saveSecret(keyName(account, team), keys.encoded())

    /** Null only when this phone did not ask to be let in to the team. */
    fun request(account: String, team: String): OwnRequest? = secret(requestName(account, team), OwnRequest::decode)

    fun saveRequest(account: String, team: String, request: OwnRequest) =
        saveSecret(requestName(account, team), request.encoded())

    private fun <T : Any> secret(name: String, decode: (ByteArray) -> T): T? = reading("the keys of a team") {
        secrets.read(name)?.let { raw ->
            try {
                decode(raw)
            } finally {
                raw.fill(0)
            }
        }
    }

    private fun saveSecret(name: String, raw: ByteArray) {
        try {
            writing("the keys of a team") { secrets.write(raw, name) }
        } finally {
            raw.fill(0)
        }
    }

    /** Null only when nothing of that name is kept. */
    fun read(account: String, team: String, name: String): ByteArray? {
        val file = file(account, team, name)
        if (!file.exists()) return null
        return reading(name) {
            val sealed = file.readBytes()
            if (sealed.size < HEADER_BYTES + TAG_BITS / 8 || sealed[0] != FORMAT) throw IOException("Not a file of this format")
            val key = fileKey(account, create = false) ?: throw IOException("The key to it is gone")
            cipher(Cipher.DECRYPT_MODE, key, sealed.copyOfRange(1, HEADER_BYTES), account, team, name)
                .doFinal(sealed, HEADER_BYTES, sealed.size - HEADER_BYTES)
        }
    }

    /** Replaces a file at once, so that one cut short never takes the place of a good one. */
    fun write(account: String, team: String, name: String, content: ByteArray) = writing(name) {
        val nonce = TeamSuite.randomBytes(HEADER_BYTES - 1)
        val key = fileKey(account, create = true)!!
        val sealed = cipher(Cipher.ENCRYPT_MODE, key, nonce, account, team, name).doFinal(content)
        replace(file(account, team, name), byteArrayOf(FORMAT), nonce, sealed)
    }

    private fun replace(target: File, vararg parts: ByteArray) {
        val folders = generateSequence(target.parentFile) { it.parentFile.takeIf { _ -> it != directory } }.toList()
        folders.asReversed().forEach(InstanceStorageLayout::ensurePrivateDir)
        val temporary = File(target.parentFile, "${target.name}.tmp")
        FileOutputStream(temporary).use { out ->
            InstanceStorageLayout.setOwnerOnlyFile(temporary)
            parts.forEach(out::write)
            out.fd.sync()
        }
        Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    /** The files kept of a team. */
    fun names(account: String, team: String): List<String> =
        listed(File(folder(account), checked(team))).filter(NAME::matches).sorted()

    fun delete(account: String, team: String, name: String) = writing(name) {
        Files.deleteIfExists(file(account, team, name).toPath())
        Unit
    }

    /** Leaves no key of a team on this phone, nor those it asked to be let in with. */
    fun deleteKeys(account: String, team: String) {
        deleteSecret(keyName(account, team))
        deleteRequest(account, team)
    }

    fun deleteRequest(account: String, team: String) = deleteSecret(requestName(account, team))

    private fun deleteSecret(name: String) = writing("the keys of a team") {
        secrets.delete(name)
        // A key that is still there must never count as gone.
        if (secrets.read(name) != null) throw IOException("They are still there")
    }

    /** Leaves nothing of a team on this phone, its keys first. */
    fun forget(account: String, team: String) {
        deleteKeys(account, team)
        writing("a team") {
            val folder = File(folder(account), checked(team))
            folder.deleteRecursively()
            if (folder.exists()) throw IOException("Some of it is still there")
        }
    }

    private fun fileKey(account: String, create: Boolean): SecretKeySpec? {
        fileKeys[account]?.let { return it }
        val name = "$FILE_KEY_PREFIX${checked(account)}"
        val raw = secrets.read(name) ?: if (create) secrets.add(TeamSuite.randomBytes(32), name) else return null
        if (raw.size != 32) throw IOException("Not a key of this format")
        return SecretKeySpec(raw, "AES").also {
            raw.fill(0)
            fileKeys[account] = it
        }
    }

    /** A file says whose it is and what, so one put in another's place does not open. */
    private fun cipher(mode: Int, key: SecretKeySpec, nonce: ByteArray, account: String, team: String, name: String): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, key, GCMParameterSpec(TAG_BITS, nonce))
            updateAAD("yuyu-team-file/v1/$account/$team/$name".toByteArray(Charsets.US_ASCII))
        }

    private fun folder(account: String) = File(directory, checked(account))

    private fun listed(folder: File): List<String> = reading("what is kept of teams") {
        folder.list()?.asList() ?: if (folder.exists()) throw IOException("The folder does not open") else emptyList()
    }

    private fun file(account: String, team: String, name: String): File {
        require(NAME.matches(name)) { "Not a name for a file" }
        return File(File(folder(account), checked(team)), name)
    }

    private fun keyName(account: String, team: String) = "$TEAM_KEY_PREFIX${checked(account)}/${checked(team)}"

    private fun requestName(account: String, team: String) = "$REQUEST_PREFIX${checked(account)}/${checked(team)}"

    private fun checked(id: String): String {
        require(TeamIds.isCanonical(id)) { "Not an id of the team service" }
        return id
    }

    private inline fun <T> reading(what: String, block: () -> T): T = attempt("Could not read $what", block)

    private inline fun <T> writing(what: String, block: () -> T): T = synchronized(writeLock) {
        if (isClosed) throw TeamStoreException("Nothing is kept for this server any more")
        attempt("Could not write $what", block)
    }

    private inline fun <T> attempt(message: String, block: () -> T): T = try {
        block()
    } catch (e: IOException) {
        throw TeamStoreException(message, e)
    } catch (e: GeneralSecurityException) {
        throw TeamStoreException(message, e)
    } catch (e: TeamCryptoException) {
        throw TeamStoreException(message, e)
    } catch (e: IllegalStateException) {
        // How the app's vault reports a keystore that does not answer.
        throw TeamStoreException(message, e)
    }

    private companion object {
        const val FORMAT: Byte = 1
        const val HEADER_BYTES = 13
        const val TAG_BITS = 128
        const val TEAM_KEY_PREFIX = "team/"
        const val REQUEST_PREFIX = "team-request/"
        const val FILE_KEY_PREFIX = "team-files/"
        const val LAST_ACCOUNT = "last-account"
        val NAME = Regex("[a-z0-9-]+")
    }
}
