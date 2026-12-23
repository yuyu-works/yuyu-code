package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions

class TeamStoreTest {
    @TempDir
    lateinit var folder: File

    private val secrets = MemorySecretStore()
    private val store by lazy { TeamStore(File(folder, "teams"), secrets) }

    private fun keys() = TeamKeys(
        device = TeamSuite.generateDevice(),
        team = mapOf(1L to TeamSuite.randomBytes(32), 2L to TeamSuite.randomBytes(32)),
        projects = mapOf(PROJECT to mapOf(4L to TeamSuite.randomBytes(32))),
        head = ChainHead(7, TeamSuite.randomBytes(32)),
    )

    /** A request that is as far as it goes, with everything in it that one can have. */
    private fun request(): OwnRequest {
        val checker = TeamSuite.generateDevice()
        return OwnRequest.of(Scope(TeamIds.bytes(OTHER_TEAM), TeamIds.bytes(TEAM)), ME, hasCode = true).copy(
            anchor = ChainHead(3, TeamSuite.randomBytes(32)),
            expiresAtMs = 1_700_000_000_000,
            check = OfferedCheck(checker.keys(), 1, OTHER, "林晓", TeamSuite.randomBytes(16), 1_700_000_600_000),
            isRevealed = true,
            isMatched = true,
        )
    }

    private fun file(account: String, team: String, name: String) = File(File(File(File(folder, "teams"), account), team), name)

    @Test
    fun `keys come back as they were`() {
        assertNull(store.keys(ME, TEAM))
        val keys = keys()
        store.saveKeys(ME, TEAM, keys)

        val kept = TeamStore(File(folder, "teams"), secrets).keys(ME, TEAM)!!
        assertEquals(keys.device, kept.device)
        assertEquals(keys.head, kept.head)
        assertEquals(setOf(1L, 2L), kept.team.keys)
        assertArrayEquals(keys.team.getValue(2), kept.of(null).getValue(2))
        assertArrayEquals(keys.projects.getValue(PROJECT).getValue(4), kept.of(PROJECT).getValue(4))
        // Another account of the same team has none.
        assertNull(store.keys(OTHER, TEAM))
    }

    @Test
    fun `printing keys shows none of them`() {
        val keys = keys()
        val printed = listOf(keys, keys.device, listOf(keys), runCatching { error("With $keys") }.exceptionOrNull()).joinToString()
        val secret = listOf(keys.device!!.seed, keys.device!!.secret) + keys.team.values + keys.projects.values.flatMap { it.values }
        for (raw in secret) {
            assertFalse(TeamSuite.hexEncode(raw) in printed, printed)
            assertFalse(TeamBytes.encode(raw) in printed, printed)
            assertFalse(raw.joinToString() in printed, printed)
        }
    }

    @Test
    fun `a request to be let in comes back as it was`() {
        assertNull(store.request(ME, TEAM))
        val whole = request()
        val fresh = OwnRequest.of(Scope(TeamIds.bytes(OTHER_TEAM), TeamIds.bytes(TEAM)), ME, hasCode = false)
        for (asked in listOf(whole, fresh)) {
            store.saveRequest(ME, TEAM, asked)
            val kept = TeamStore(File(folder, "teams"), secrets).request(ME, TEAM)!!
            assertEquals(asked.device, kept.device)
            assertEquals(asked.record, kept.record)
            assertEquals(asked.anchor, kept.anchor)
            // What the other side sees of it and compares is the same as before.
            assertEquals(asked.code, kept.code)
            assertEquals(asked.digits, kept.digits)
            assertEquals(asked.shown(ME), kept.shown(ME))
        }
        assertNotNull(whole.code)
        assertNotNull(whole.digits)
        assertNull(fresh.code)
        // It is no key of the team, and another account has none.
        assertNull(store.keys(ME, TEAM))
        assertNull(store.request(OTHER, TEAM))
    }

    @Test
    fun `printing a request shows nothing that only this phone may know`() {
        val asked = request()
        val codes = RequestCodes(asked.code, asked.digits)
        val printed = listOf(asked, codes, listOf(asked), mapOf(TEAM to codes), runCatching { error("With $asked") }.exceptionOrNull()).joinToString()
        for (raw in listOf(asked.device.seed, asked.device.secret, asked.nonce, asked.secret!!, asked.check!!.nonce)) {
            assertFalse(TeamSuite.hexEncode(raw) in printed, printed)
            assertFalse(TeamBytes.encode(raw) in printed, printed)
            assertFalse(raw.joinToString() in printed, printed)
        }
        assertFalse(asked.code!! in printed, printed)
        assertFalse(asked.digits!!.filter(Char::isDigit) in printed.filter(Char::isDigit), printed)
    }

    @Test
    fun `what is there and cannot be read is not taken for missing`() {
        assertNull(store.read(ME, TEAM, "state"))
        store.write(ME, TEAM, "state", "kept".toByteArray())
        val file = file(ME, TEAM, "state")
        val sealed = file.readBytes()

        for (damaged in listOf(ByteArray(0), sealed.copyOf(sealed.size - 1), sealed.copyOf().also { it[sealed.size / 2]++ }, "plain".toByteArray())) {
            file.writeBytes(damaged)
            assertThrows(TeamStoreException::class.java) { store.read(ME, TEAM, "state") }
        }
        file.writeBytes(sealed)
        assertEquals("kept", store.read(ME, TEAM, "state")!!.toString(Charsets.UTF_8))

        // The key to the files is gone, or the keystore does not answer.
        assertThrows(TeamStoreException::class.java) { TeamStore(File(folder, "teams"), MemorySecretStore()).read(ME, TEAM, "state") }
        val silent = object : SecretStore by secrets {
            override fun read(account: String): ByteArray? = throw IllegalStateException("No answer")
        }
        assertThrows(TeamStoreException::class.java) { TeamStore(File(folder, "teams"), silent).read(ME, TEAM, "state") }
        assertThrows(TeamStoreException::class.java) { TeamStore(File(folder, "teams"), silent).keys(ME, TEAM) }
        assertThrows(TeamStoreException::class.java) { TeamStore(File(folder, "teams"), silent).request(ME, TEAM) }

        secrets.write("no keys".toByteArray(), "team/$ME/$TEAM")
        assertThrows(TeamStoreException::class.java) { store.keys(ME, TEAM) }
        secrets.write("no request".toByteArray(), "team-request/$ME/$TEAM")
        assertThrows(TeamStoreException::class.java) { store.request(ME, TEAM) }
    }

    @Test
    fun `a file is of no use by itself or in another's place`() {
        store.write(ME, TEAM, "text-team", "Settlement rules".toByteArray())
        val file = file(ME, TEAM, "text-team")
        assertFalse("Settlement" in file.readText(Charsets.ISO_8859_1))
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(file.toPath())))

        for (place in listOf(file(ME, TEAM, "text-other"), file(ME, OTHER_TEAM, "text-team"), file(OTHER, TEAM, "text-team"))) {
            store.write(place.parentFile.parentFile.name, place.parentFile.name, place.name, ByteArray(1))
            file.copyTo(place, overwrite = true)
            assertThrows(TeamStoreException::class.java, { store.read(place.parentFile.parentFile.name, place.parentFile.name, place.name) }, place.path)
        }
    }

    @Test
    fun `forgetting one team leaves the others`() {
        for (team in listOf(TEAM, OTHER_TEAM)) {
            store.saveKeys(ME, team, keys())
            store.saveRequest(ME, team, request())
            store.write(ME, team, "state", team.toByteArray())
        }
        assertEquals(listOf(TEAM, OTHER_TEAM).sorted(), store.teams(ME))

        store.forget(ME, TEAM)
        assertEquals(listOf(OTHER_TEAM), store.teams(ME))
        assertNull(store.keys(ME, TEAM))
        assertNull(store.request(ME, TEAM))
        assertNull(store.read(ME, TEAM, "state"))
        assertNotNull(store.keys(ME, OTHER_TEAM))
        assertNotNull(store.request(ME, OTHER_TEAM))
        assertEquals(OTHER_TEAM, store.read(ME, OTHER_TEAM, "state")!!.toString(Charsets.UTF_8))
    }

    @Test
    fun `whoever was signed in last is known without a sign-in`() {
        assertNull(store.lastAccount())
        for (account in listOf(ME, OTHER)) {
            store.keepLastAccount(account)
            assertEquals(account, TeamStore(File(folder, "teams"), secrets).lastAccount())
        }
        // It is nobody's folder.
        assertEquals(emptyList<String>(), store.teams(OTHER))
    }

    @Test
    fun `keys that stay do not count as deleted`() {
        for (kept in listOf("team", "team-request")) {
            store.saveKeys(ME, TEAM, keys())
            store.saveRequest(ME, TEAM, request())
            val stubborn = TeamStore(
                File(folder, "teams"),
                object : SecretStore by secrets {
                    override fun delete(account: String) = if (account.startsWith("$kept/")) Unit else secrets.delete(account)
                },
            )
            assertThrows(TeamStoreException::class.java) { stubborn.deleteKeys(ME, TEAM) }
        }
    }

    @Test
    fun `nothing is written after the server was removed`() {
        store.saveKeys(ME, TEAM, keys())
        store.close()
        folder.deleteRecursively()
        secrets.delete("team/$ME/$TEAM")
        secrets.delete("team-files/$ME")

        assertThrows(TeamStoreException::class.java) { store.write(ME, TEAM, "state", ByteArray(1)) }
        assertThrows(TeamStoreException::class.java) { store.saveKeys(ME, TEAM, keys()) }
        assertThrows(TeamStoreException::class.java) { store.keepLastAccount(ME) }
        assertFalse(folder.exists())
        assertNull(secrets.read("team/$ME/$TEAM"))
        assertNull(secrets.read("team-files/$ME"))
    }

    @Test
    fun `a name that is no id never becomes a path`() {
        for (id in listOf("..", "../$TEAM", "", TEAM.uppercase())) {
            assertTrue(runCatching { store.write(ME, id, "state", ByteArray(1)) }.isFailure, id)
            assertTrue(runCatching { store.write(id, TEAM, "state", ByteArray(1)) }.isFailure, id)
        }
        assertTrue(runCatching { store.write(ME, TEAM, "../state", ByteArray(1)) }.isFailure)
        assertFalse(File(folder, "teams").exists())
    }

    private companion object {
        const val ME = "5a3c0000-0000-4000-8000-000000000003"
        const val OTHER = "5a3c0000-0000-4000-8000-000000000004"
        const val TEAM = "5a3c0000-0000-4000-8000-000000000002"
        const val OTHER_TEAM = "5a3c0000-0000-4000-8000-000000000012"
        const val PROJECT = "5a3c0000-0000-4000-8000-000000000022"
    }
}
