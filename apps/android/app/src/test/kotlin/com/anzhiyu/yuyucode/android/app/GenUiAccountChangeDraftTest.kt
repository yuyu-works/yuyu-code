package com.anzhiyu.yuyucode.android.app

import android.app.Application
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.GENUI_STATE_SAVE_DEBOUNCE_MS
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiStatus
import com.anzhiyu.yuyucode.kit.model.GenUiValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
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
    fun openGenUiCardRemainsEditableAndSavableAfterAccountChanges() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        val model = AppModel(RuntimeEnvironment.getApplication())
        try {
            model.setRelayEnabled(false)
            model.loadDemoHostIfEmpty(bench = true)
            dispatcher.scheduler.runCurrent()

            val host = model.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            channel.respondOk("genui.saveState")

            val key = GenUiCardKey(hostId = host.id, sessionId = "sess-demo-1", entryId = "card-1")
            val card = model.genUiDrafts.open(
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
                .get(model.account) as MutableStateFlow<AccountStatus>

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
            val routineBeforeSignIn = model.routineDrafts
            statusFlow.value = accountA
            dispatcher.scheduler.runCurrent()
            assertNotSame(routineBeforeSignIn, model.routineDrafts)

            val routineBeforeSwitch = model.routineDrafts
            statusFlow.value = accountB
            dispatcher.scheduler.runCurrent()
            assertNotSame(routineBeforeSwitch, model.routineDrafts)

            val routineBeforeSignOut = model.routineDrafts
            statusFlow.value = AccountStatus.PlainSignedOut
            dispatcher.scheduler.runCurrent()
            assertNotSame(routineBeforeSignOut, model.routineDrafts)

            // The open card must keep its unsaved draft, stay editable, and save to the host.
            assertEquals(GenUiValue.of("before"), card.currentDraft()["answer"])
            assertEquals(GenUiValue.of("before"), model.genUiDrafts.currentDraft(key)?.get("answer"))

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
            card.dispose()
        } finally {
            model.state.value.hosts.forEach { it.stop() }
            runCatching {
                val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                (scopeField.get(model) as CoroutineScope).cancel()
            }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }
}
