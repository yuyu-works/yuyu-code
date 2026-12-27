package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class RdNodeConsentTest {
    private var saved: String? = null
    private val consent = RdNodeConsent("account-service", { saved }, { saved = it })
    private fun node(id: String = "one", generation: Long = 1, pin: String = "pin", family: String = "login") =
        RdRelayGrant(id, "origin", pin, "name", emptyMap(), generation, 3, "secret", 1000, "alias", family)

    @Test fun onlyTheLastAccountNodeGenerationAndPinAreRecognized() {
        val grant = node()
        assertFalse(consent.approved("account", grant))
        consent.remember("account", grant) { true }
        assertTrue(consent.approved("account", grant))
        assertFalse(requireNotNull(saved).contains("account"))
        assertFalse(consent.approved("other", grant))
        assertFalse(consent.approved("account", node("two")))
        assertFalse(consent.approved("account", node(generation = 2)))
        assertFalse(consent.approved("account", node(pin = "changed")))
        assertFalse(consent.approved("account", node(family = "another-login")))
        assertFalse(RdNodeConsent("other-service", { saved }, {}).approved("account", grant))
        consent.remember("account", node("two")) { true }
        assertFalse(consent.approved("account", grant))
        consent.clear()
        assertNull(saved)
    }

    @Test fun switchRequiresConsentForTheCurrentAuthorization() = runBlocking {
        val fixture = RdTestCatalog("acct_1", consent = consent)
        val service = fixture.service
        try {
            service.setActive(true)
            val grant = checkNotNull(service.rdGrant())
            val target = checkNotNull(service.desktopNode(grant.id))
            assertFalse(service.confirmDesktopSwitch(target, "en", { true }) { false })
            assertNull(saved)
            assertFalse(service.confirmDesktopSwitch(target, "en", { true }) {
                service.setOfficialOnly(true)
                true
            })
            assertNull(saved)
            assertNull(service.desktopNode(grant.id))
            service.setOfficialOnly(false)
            val next = checkNotNull(service.rdGrant())
            assertFalse(service.confirmDesktopSwitch(target, "en", { true }) { error("stale target") })
            assertTrue(service.confirmDesktopSwitch(RdNodeRef(next), "en", { true }) { it == fixture.name })
            assertTrue(consent.approved(fixture.account, next))
        } finally {
            service.close()
        }
    }

    @Test fun anAnswerAfterSignOutOrWithdrawalIsNotSaved() = runBlocking {
        val fixture = RdTestCatalog("acct_1")
        val service = fixture.service
        try {
            service.setActive(true)
            val grant = requireNotNull(service.rdGrant())
            fixture.session++
            consent.remember(fixture.account, grant) { service.isRdGrantCurrent(grant) }
            assertNull(saved)
            service.setActive(true)
            val current = requireNotNull(service.rdGrant())
            service.setOfficialOnly(true)
            consent.remember(fixture.account, current) { service.isRdGrantCurrent(current) }
            assertNull(saved)
        } finally {
            service.close()
        }
    }
}
