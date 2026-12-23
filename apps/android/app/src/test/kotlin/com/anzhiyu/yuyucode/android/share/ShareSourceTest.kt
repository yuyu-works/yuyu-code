package com.anzhiyu.yuyucode.android.share

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ShareSourceTest {
    private val own = setOf("app.example.files", "app.example.startup")

    @Test
    fun `takes a file another app offers`() {
        val source = shareSourceOf(isContent = true, provider = "gallery.example.media", ownProviders = own)
        assertEquals(ShareSource.OTHER_APP, source)
        assertTrue(acceptsShareFrom(source))
    }

    @Test
    fun `refuses a file of its own, whichever provider serves it`() {
        for (provider in own) {
            val source = shareSourceOf(isContent = true, provider = provider, ownProviders = own)
            assertEquals(ShareSource.OWN_APP, source)
            assertFalse(acceptsShareFrom(source))
        }
    }

    @Test
    fun `refuses what no app offers`() {
        val sources = listOf(
            shareSourceOf(isContent = false, provider = "gallery.example.media", ownProviders = own),
            shareSourceOf(isContent = true, provider = null, ownProviders = own),
            shareSourceOf(isContent = true, provider = "", ownProviders = own),
        )
        for (source in sources) {
            assertEquals(ShareSource.NOT_OFFERED, source)
            assertFalse(acceptsShareFrom(source))
        }
    }

    @Test
    fun `refuses a file whose owner it cannot tell`() {
        val source = shareSourceOf(isContent = true, provider = "gallery.example.media", ownProviders = null)
        assertEquals(ShareSource.UNKNOWN, source)
        assertFalse(acceptsShareFrom(source))
    }
}
