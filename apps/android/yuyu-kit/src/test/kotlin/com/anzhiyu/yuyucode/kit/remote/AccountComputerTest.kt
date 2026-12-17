package com.anzhiyu.yuyucode.kit.remote

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.account.AccountClient

/** Every computer of the account once, with its state, as each client lists them. */
class AccountComputerTest {
    private val now = 1_800_000_000_000L

    private fun key(byte: Int) = ByteArray(32) { byte.toByte() }

    private fun listed(name: String, key: Int, clientId: String? = null) = AccountHost(
        relayId = Relay.hostId(key(key)),
        publicKey = key(key),
        name = name,
        platform = "darwin",
        relays = listOf(Relay.MAIN),
        clientId = clientId,
    )

    private fun client(
        name: String,
        id: String = "c-$name",
        kind: AccountClient.Kind = AccountClient.Kind.DESKTOP,
        agoMs: Long?,
    ) = AccountClient(
        id = id,
        kind = kind,
        name = name,
        os = "macOS 27.1",
        version = "0.3.0",
        lastUsedAtMs = agoMs?.let { now - it },
        current = false,
    )

    @Test
    fun `gives each computer its state and next step`() {
        val studio = listed("Mac Studio", key = 1)
        val mini = listed("Mac mini", key = 2)
        val known = KnownHost(name = "Mac mini", publicKey = mini.publicKey)
        val laptop = KnownHost(name = "MacBook Air", publicKey = key(9))
        val server = KnownHost(name = "Server", publicKey = key(8), accountId = "acct-a")
        val elsewhere = KnownHost(name = "Lab", publicKey = key(7), accountId = "acct-b")
        val clients = listOf(
            client("Mac Studio", agoMs = 10_000),
            client("Build box", kind = AccountClient.Kind.DAEMON, agoMs = 60_000),
            client("Old PC", agoMs = 3 * 86_400_000L),
            client("Never", agoMs = null),
            client("MacBook Air", agoMs = 10_000),
            client("mac mini", agoMs = 10_000),
            AccountClient("me", AccountClient.Kind.ANDROID, "Pixel", "Android 16", null, now, current = true),
            AccountClient("web", AccountClient.Kind.WEB, "Chrome", "", null, now, current = false),
        )
        val rows = AccountComputer.merge(
            listed = listOf(studio, mini),
            clients = clients,
            known = listOf(known, laptop, server, elsewhere),
            accountId = "acct-a",
            nowMs = now,
        )
        assertEquals(listOf("Mac Studio", "Mac mini", "MacBook Air", "Server", "Build box", "Old PC", "Never"), rows.map { it.name })
        assertEquals(AccountComputer.State.Connect(studio), rows[0].state)
        assertEquals(studio.relayId, rows[0].id)
        assertEquals("c-Mac Studio", rows[0].client?.id)
        assertEquals(AccountComputer.State.Added(known.id), rows[1].state)
        // The account's client of a listed computer is matched by name, in any case, and listed once.
        assertEquals("c-mac mini", rows[1].client?.id)
        assertEquals(AccountComputer.State.Added(laptop.id), rows[2].state)
        // A known host of this account is added though neither the relay nor the account lists it.
        assertEquals(AccountComputer.State.Added(server.id), rows[3].state)
        assertEquals(AccountComputer.State.RemoteOff, rows[4].state)
        assertEquals(AccountComputer.State.Offline(now - 3 * 86_400_000L), rows[5].state)
        assertEquals(AccountComputer.State.Offline(null), rows[6].state)
    }

    @Test
    fun `computers of one name are each paired by their relay id`() {
        val first = listed("Mac", key = 1)
        val second = listed("Mac", key = 2)
        // Added by its relay id, though this device kept the host under another name.
        val known = KnownHost(
            name = "Office Mac",
            publicKey = key(5),
            relay = HostRelay(id = first.relayId, urls = listOf(Relay.MAIN)),
        )
        val rows = AccountComputer.merge(
            listed = listOf(first, second),
            clients = listOf(client("Mac", agoMs = 10_000)),
            known = listOf(known),
            nowMs = now,
        )
        assertEquals(listOf(second.relayId, first.relayId), rows.map { it.id })
        assertEquals(second, rows[0].host)
        assertEquals(AccountComputer.State.Added(known.id), rows[1].state)
        assertNull(rows[1].host)
    }

    @Test
    fun `a known computer of the same name and another key is not taken for a listed one`() {
        val listedMac = listed("Mac", key = 1)
        val knownMac = KnownHost(name = "Mac", publicKey = key(2))
        val rows = AccountComputer.merge(listed = listOf(listedMac), clients = emptyList(), known = listOf(knownMac), nowMs = now)
        assertEquals(listOf(AccountComputer.State.Connect(listedMac)), rows.map { it.state })
    }

    @Test
    fun `tells no computer remote access is off when the relay was not asked`() {
        val rows = AccountComputer.merge(
            listed = null,
            clients = listOf(client("Mac Studio", agoMs = 10_000)),
            known = emptyList(),
            nowMs = now,
        )
        assertEquals(listOf(AccountComputer.State.Offline(now - 10_000)), rows.map { it.state })
    }

    @Test
    fun `merges an unpaired renamed host with its account client by relay-verified clientId`() {
        val renamed = listed("company-windows", key = 1, clientId = "fam-1")
        val accountClient = client(name = "DESKTOP-0N667TT", id = "fam-1", agoMs = 10_000)

        val rows = AccountComputer.merge(
            listed = listOf(renamed),
            clients = listOf(accountClient),
            known = emptyList(),
            nowMs = now,
        )

        assertEquals(1, rows.size)
        assertEquals(renamed.relayId, rows[0].id)
        assertEquals("company-windows", rows[0].name)
        assertEquals("fam-1", rows[0].client?.id)
        assertEquals(AccountComputer.State.Connect(renamed), rows[0].state)
    }

    @Test
    fun `merges a renamed host even when its account client would otherwise appear offline`() {
        val renamed = listed("company-windows", key = 1, clientId = "fam-1")
        val staleClient = client(name = "DESKTOP-0N667TT", id = "fam-1", agoMs = 3 * 86_400_000L)

        val rows = AccountComputer.merge(
            listed = listOf(renamed),
            clients = listOf(staleClient),
            known = emptyList(),
            nowMs = now,
        )

        assertEquals(1, rows.size)
        assertEquals("company-windows", rows[0].name)
        assertEquals("fam-1", rows[0].client?.id)
        assertEquals(AccountComputer.State.Connect(renamed), rows[0].state)
    }

    @Test
    fun `keeps a distinct computer using the old hostname separate when renamed host matches by clientId`() {
        val renamed = listed("company-windows", key = 1, clientId = "fam-1")
        val renamedClient = client(name = "DESKTOP-0N667TT", id = "fam-1", agoMs = 10_000)
        val otherComputer = client(name = "DESKTOP-0N667TT", id = "fam-2", agoMs = 20_000)

        val rows = AccountComputer.merge(
            listed = listOf(renamed),
            clients = listOf(renamedClient, otherComputer),
            known = emptyList(),
            nowMs = now,
        )

        assertEquals(listOf("company-windows", "DESKTOP-0N667TT"), rows.map { it.name })
        assertEquals(AccountComputer.State.Connect(renamed), rows[0].state)
        assertEquals("fam-1", rows[0].client?.id)
        assertEquals(AccountComputer.State.RemoteOff, rows[1].state)
        assertEquals("fam-2", rows[1].client?.id)
    }

    @Test
    fun `clientId match runs before name fallback so another listed host cannot steal a claimed client`() {
        val legacyHost = listed("DESKTOP-0N667TT", key = 1, clientId = null)
        val renamedHost = listed("company-windows", key = 2, clientId = "fam-1")
        val renamedClient = client(name = "DESKTOP-0N667TT", id = "fam-1", agoMs = 10_000)
        val legacyClient = client(name = "DESKTOP-0N667TT", id = "fam-2", agoMs = 15_000)

        val rows = AccountComputer.merge(
            listed = listOf(legacyHost, renamedHost),
            clients = listOf(renamedClient, legacyClient),
            known = emptyList(),
            nowMs = now,
        )

        assertEquals(listOf("DESKTOP-0N667TT", "company-windows"), rows.map { it.name })
        assertEquals("fam-2", rows[0].client?.id)
        assertEquals("fam-1", rows[1].client?.id)

        // Even without a second client, the legacy host must not steal fam-1 from renamedHost.
        val singleClientRows = AccountComputer.merge(
            listed = listOf(legacyHost, renamedHost),
            clients = listOf(renamedClient),
            known = emptyList(),
            nowMs = now,
        )
        assertEquals(listOf("DESKTOP-0N667TT", "company-windows"), singleClientRows.map { it.name })
        assertNull(singleClientRows[0].client)
        assertEquals("fam-1", singleClientRows[1].client?.id)
    }

    @Test
    fun `merges a known renamed host with its client by clientId without duplicating it`() {
        val renamed = listed("company-windows", key = 1, clientId = "fam-1")
        val known = KnownHost(name = "DESKTOP-0N667TT", publicKey = renamed.publicKey)
        val accountClient = client(name = "DESKTOP-0N667TT", id = "fam-1", agoMs = 10_000)

        val rows = AccountComputer.merge(
            listed = listOf(renamed),
            clients = listOf(accountClient),
            known = listOf(known),
            nowMs = now,
        )

        assertEquals(1, rows.size)
        assertEquals("company-windows", rows[0].name)
        assertEquals("fam-1", rows[0].client?.id)
        assertEquals(AccountComputer.State.Added(known.id), rows[0].state)
    }

    @Test
    fun `falls back to case-insensitive name matching when listed hosts omit clientId`() {
        val legacyHost = listed("Mac Studio", key = 1, clientId = null)
        val accountClient = client(name = "mac studio", id = "fam-legacy", agoMs = 10_000)

        val rows = AccountComputer.merge(
            listed = listOf(legacyHost),
            clients = listOf(accountClient),
            known = emptyList(),
            nowMs = now,
        )

        assertEquals(1, rows.size)
        assertEquals("Mac Studio", rows[0].name)
        assertEquals("fam-legacy", rows[0].client?.id)
        assertEquals(AccountComputer.State.Connect(legacyHost), rows[0].state)
    }
}
