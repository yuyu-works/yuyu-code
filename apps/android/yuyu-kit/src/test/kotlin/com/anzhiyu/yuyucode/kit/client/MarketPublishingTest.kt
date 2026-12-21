package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.CommunityListing
import com.anzhiyu.yuyucode.kit.model.ListingChange
import com.anzhiyu.yuyucode.kit.model.ListingVisibility
import com.anzhiyu.yuyucode.kit.model.MineListing
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.PublishVisibility

@OptIn(ExperimentalCoroutinesApi::class)
class MarketPublishingTest {
    @Test
    fun `only a signed in host with explicit permission can publish`() = runTest {
        val channel = FixtureChannel()
        val client = HostClient(channel)
        val updates = mutableListOf<String?>()
        backgroundScope.launch { client.observePublishingAccount { updates.add(it?.email) } }
        val email = "demo@example.com"
        for ((account, allowed) in listOf(
            """{"email":"$email","publishing":true}""" to true,
            """{"email":"$email","publishing":false}""" to false,
            "null" to false,
            """{"email":"$email"}""" to false,
            """{"email":"$email","publishing":"true"}""" to false,
            """{"publishing":true}""" to false,
            """{"email":"","publishing":true}""" to false,
        )) {
            val response = """{"account":$account}"""
            channel.respondJson("market.account", response)
            if (updates.isNotEmpty()) channel.emitEvent("market.publishedChanged")
            runCurrent()
            assertEquals(if (allowed) email else null, updates.last())
        }
        assertEquals(7, updates.size)
        channel.respondJson("market.published", """{"account":{"email":"$email","publishing":true}}""")
        assertTrue(client.marketPublished().account!!.publishing)
        channel.respondJson("market.published", """{"account":{"email":"$email"}}""")
        assertFalse(client.marketPublished().account!!.publishing)
    }

    @Test
    fun `an unreadable account revokes access and a fresh event cancels an old read`() = runTest {
        val channel = FixtureChannel().respondJson(
            "market.account",
            """{"account":{"email":"demo@example.com","publishing":true}}""",
        )
        val updates = mutableListOf<Boolean>()
        backgroundScope.launch { HostClient(channel).observePublishingAccount { updates.add(it != null) } }
        runCurrent()
        channel.fail("market.account", "offline")
        channel.emitEvent("market.publishedChanged")
        runCurrent()
        assertEquals(listOf(true, false), updates)
        channel.handle("market.account") { awaitCancellation() }
        channel.emitEvent("market.publishedChanged")
        runCurrent()
        channel.respondJson("market.account", """{"account":null}""")
        channel.emitEvent("market.publishedChanged")
        runCurrent()
        assertEquals(listOf(true, false, false), updates)
    }

    @Test
    fun `account switch hides the old identity before the new read returns`() = runTest {
        val channel = FixtureChannel().respondJson(
            "market.account",
            """{"account":{"email":"demo@example.com","publishing":true}}""",
        )
        val updates = mutableListOf<Boolean>()
        backgroundScope.launch { HostClient(channel).observePublishingAccount { updates.add(it != null) } }
        runCurrent()
        channel.handle("market.account") { awaitCancellation() }
        channel.emitEvent("market.publishedChanged", JsonObject(mapOf("accountChanged" to JsonPrimitive(true))))
        runCurrent()
        assertEquals(listOf(true, false), updates)
    }

    @Test
    fun `an enabled host can check a draft publish and open the community listing`() = runTest {
        val channel = FixtureChannel()
        registerMarketplaceDemo(channel, nowMs = 1800000000000.0)
        val client = HostClient(channel)
        val page = client.marketPublished()
        assertEquals(client.marketAccount(), page.account)
        assertTrue(page.account!!.publishing)
        val draft = page.drafts.first()
        val plan = client.checkFolder(draft.path, draft.id)
        assertTrue(plan.problems.isEmpty())
        val result = client.publishFolder(
            draft.path,
            draft.id,
            visibility = PublishVisibility.fromListingVisibility(plan.ask!!.visibility),
        )
        assertEquals(draft.listingId, result.listing.id)
        assertEquals(plan.ask!!.version, result.held)
        val preview = client.communityListing(result.listing.id) as CommunityListing.Listed
        assertEquals(result.listing.slug, preview.listing.slug)
    }

    @Test
    fun `a listing with reviewed text only sends who can see it`() {
        fun listing(extra: String) = ModelJson.decodeFromString<MineListing>(
            """{"id":"1","handle":"demo","slug":"notes","name":"Notes","kind":"skill"$extra}""",
        )
        val change = ListingChange("New", "Line", "About", ListingVisibility.UNLISTED)
        assertEquals(
            ListingChange(visibility = ListingVisibility.UNLISTED),
            listing(""","textLocked":true""").allowed(change),
        )
        assertEquals(change, listing(""","textLocked":false""").allowed(change))
        assertEquals(change, listing("").allowed(change))
    }
}
