package com.anzhiyu.yuyucode.android.app

import android.app.Application
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.genUiSubmit
import com.anzhiyu.yuyucode.kit.model.GENUI_STATE_SAVE_DEBOUNCE_MS
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiStatus
import com.anzhiyu.yuyucode.kit.model.GenUiValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class GenUiAccountChangeDraftTest {

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun openGenUiCardRemainsEditableSavableAndSubmittableAfterAccountChanges() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        var model: AppModel? = null
        try {
            val app = AppModel(RuntimeEnvironment.getApplication())
            model = app
            app.setRelayEnabled(false)
            app.loadDemoHostIfEmpty(bench = true)
            dispatcher.scheduler.runCurrent()

            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            channel.respondOk("genui.saveState")
            channel.respondOk("genui.submit")

            val key = GenUiCardKey(hostId = host.id, sessionId = "sess-demo-1", entryId = "card-1")
            val card = app.genUiDrafts.open(
                key = key,
                initialState = mapOf("answer" to GenUiValue.of("")),
                status = GenUiStatus.WAITING,
            )
            card.attach()

            // Leave an unsaved debounced edit open before account state changes.
            assertNotNull(card.editField("answer", GenUiValue.of("before")))
            dispatcher.scheduler.advanceTimeBy(100L)
            dispatcher.scheduler.runCurrent()
            assertTrue(channel.recorded.none { it.method == "genui.saveState" })

            @Suppress("UNCHECKED_CAST")
            val statusFlow = YuyuAccount::class.java
                .getDeclaredField("_status")
                .apply { isAccessible = true }
                .get(app.account) as MutableStateFlow<AccountStatus>

            val accountA = AccountStatus.SignedIn(
                SignedInAccount(
                    profile = AccountProfile(id = "acct-a", email = "a@example.com"),
                    subscription = "none",
                ),
            )
            val accountB = AccountStatus.SignedIn(
                SignedInAccount(
                    profile = AccountProfile(id = "acct-b", email = "b@example.com"),
                    subscription = "none",
                ),
            )

            // Confirm AppModel's account-change branch runs across sign-in, switch, and sign-out.
            val routineBeforeSignIn = app.routineDrafts
            statusFlow.value = accountA
            dispatcher.scheduler.runCurrent()
            assertNotSame(routineBeforeSignIn, app.routineDrafts)

            val routineBeforeSwitch = app.routineDrafts
            statusFlow.value = accountB
            dispatcher.scheduler.runCurrent()
            assertNotSame(routineBeforeSwitch, app.routineDrafts)

            val routineBeforeSignOut = app.routineDrafts
            statusFlow.value = AccountStatus.PlainSignedOut
            dispatcher.scheduler.runCurrent()
            assertNotSame(routineBeforeSignOut, app.routineDrafts)

            // The open card must keep its unsaved draft, stay editable, and save to the host.
            assertEquals(GenUiValue.of("before"), card.currentDraft()["answer"])
            assertEquals(GenUiValue.of("before"), app.genUiDrafts.currentDraft(key)?.get("answer"))

            val edited = card.editField("answer", GenUiValue.of("after"))
            assertNotNull(edited)
            assertEquals(GenUiValue.of("after"), edited?.get("answer"))

            dispatcher.scheduler.advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
            dispatcher.scheduler.runCurrent()

            val saves = channel.recorded.filter { it.method == "genui.saveState" }
            assertEquals(1, saves.size)
            assertEquals(
                "after",
                saves.single().params["state"]?.jsonObject?.get("answer")?.jsonPrimitive?.content,
            )

            // Submitting the card after account changes must send genui.submit and settle it.
            val submitState = card.currentDraft()
            card.beginTerminalAction()
            var submitted = false
            try {
                runBlocking {
                    host.client.genUiSubmit(
                        sessionId = key.sessionId,
                        entryId = key.entryId,
                        action = "confirm",
                        state = submitState,
                    )
                }
                submitted = true
            } finally {
                card.endTerminalAction(succeeded = submitted)
            }

            val submits = channel.recorded.filter { it.method == "genui.submit" }
            assertEquals(1, submits.size)
            assertEquals(key.sessionId, submits.single().params["sessionId"]?.jsonPrimitive?.content)
            assertEquals(key.entryId, submits.single().params["entryId"]?.jsonPrimitive?.content)
            assertEquals("confirm", submits.single().params["action"]?.jsonPrimitive?.content)
            assertEquals(
                "after",
                submits.single().params["state"]?.jsonObject?.get("answer")?.jsonPrimitive?.content,
            )
            assertTrue(card.isSettled())
            assertTrue(app.genUiDrafts.isSettled(key))
            card.dispose()
        } finally {
            model?.let { app ->
                app.state.value.hosts.forEach { it.stop() }
                runCatching {
                    val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                    (scopeField.get(app) as CoroutineScope).cancel()
                }
            }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }
}
