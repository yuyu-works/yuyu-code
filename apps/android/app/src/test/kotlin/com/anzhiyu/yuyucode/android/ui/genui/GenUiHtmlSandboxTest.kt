package com.anzhiyu.yuyucode.android.ui.genui

import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.lang.reflect.Proxy
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerAllows
import com.anzhiyu.yuyucode.android.app.answerCall
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.LightYuyuColors
import com.anzhiyu.yuyucode.android.theme.ThemeFontPreference
import com.anzhiyu.yuyucode.android.theme.toCssFontFamily
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiEntry
import com.anzhiyu.yuyucode.kit.model.GenUiMode
import com.anzhiyu.yuyucode.kit.model.GenUiSaveResult
import com.anzhiyu.yuyucode.kit.model.GenUiState
import com.anzhiyu.yuyucode.kit.model.GenUiStateDraftStore
import com.anzhiyu.yuyucode.kit.model.GenUiStatus
import com.anzhiyu.yuyucode.kit.model.GenUiValue
import com.anzhiyu.yuyucode.kit.model.ThreadRequest

class GenUiHtmlSandboxTest {

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `submit waits for reconnect and includes HTML submit-only edits without rolling back the host`() = runTest {
        var online = false
        val remote = CompletableDeferred<GenUiEntry>()
        val saved = CompletableDeferred<GenUiSaveResult>()
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            saved.await()
        })
        val initial = mapOf("b" to GenUiValue.of("old"))
        val card = store.open(GenUiCardKey("h", "s", "card"), initial, GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("phone"))
        val displayed = card.currentDraft()
        online = true
        store.flushOwedForHost("h") { remote.await() }
        val edited = displayed + ("answer" to GenUiValue.of(true))
        card.replaceState(GenUiHtmlEdit(displayed, edited).applyTo(card.currentDraft()))
        val pending = async { card.flushAndAwait(forSubmit = true) }
        runCurrent()
        assertFalse(pending.isCompleted)
        val host = mapOf("b" to GenUiValue.of("computer"))
        remote.complete(GenUiEntry("card", state = host))
        runCurrent()
        assertFalse(pending.isCompleted)
        assertEquals(listOf(edited + host), writes)
        saved.complete(GenUiSaveResult.SAVED)
        val state = requireNotNull(pending.await())
        assertEquals(edited + host, state)
        assertNull(card.beginSubmission(edited))
        val action = requireNotNull(card.beginSubmission(state))
        card.endTerminalAction(action, succeeded = true)
        assertNull(card.flushAndAwait(forSubmit = true))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `HTML submit-only edits after reconnect read before sending`() = runTest {
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, _ -> GenUiSaveResult.SAVED })
        val initial = mapOf("b" to GenUiValue.of("old"))
        val card = store.open(GenUiCardKey("h", "s", "card"), initial, GenUiStatus.ACTIVE)
        val host = mapOf("b" to GenUiValue.of("new"))
        store.flushOwedForHost("h") { GenUiEntry("card", state = host) }
        val edit = GenUiHtmlEdit(initial, initial + ("a" to GenUiValue.of("phone")))
        card.replaceState(edit.applyTo(card.currentDraft()))
        assertEquals(edit.edited + host, card.flushAndAwait(forSubmit = true))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `HTML changes accepted during submission survive failure and retry`() = runTest {
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
            writes.add(state)
            GenUiSaveResult.SAVED
        })
        val shown = mapOf("a" to GenUiValue.of(1), "remove" to GenUiValue.of(true))
        val card = store.open(GenUiCardKey("h", "s", "card"), shown, GenUiStatus.ACTIVE)
        val action = requireNotNull(card.beginSubmission(shown))
        val typed = shown + ("a" to GenUiValue.of(2))
        val last = typed - "remove"
        card.replaceState(GenUiHtmlEdit(shown, typed).applyTo(card.currentDraft()))
        card.replaceState(GenUiHtmlEdit(typed, last).applyTo(card.currentDraft()))
        runCurrent()
        assertTrue(writes.isEmpty())
        card.endTerminalAction(action, succeeded = false)
        runCurrent()
        assertEquals(last, card.currentDraft())
        assertEquals(listOf(last), writes)
        assertEquals(last, card.flushAndAwait(forSubmit = true))
    }

    @Test
    fun `HTML save advances its displayed baseline only on native acceptance`() {
        val doc = buildSandboxedGenUiDocument("<div></div>", LightYuyuColors, "{}", false)
        assertTrue(doc.contains("if (window.KettuGenUiBridge.saveState(json, displayedJson))"))
    }

    @Test
    fun `a queued HTML edit or submit only applies changes since the last WebView state`() {
        val displayed = mapOf("b" to GenUiValue.of("old"), "remove" to GenUiValue.of("yes"))
        val current = displayed + ("b" to GenUiValue.of("computer")) + ("c" to GenUiValue.of(1))
        val typed = displayed + ("a" to GenUiValue.of("phone"))
        val saved = GenUiHtmlEdit(displayed, typed).applyTo(current)
        assertEquals(current + ("a" to GenUiValue.of("phone")), saved)
        val submitted = GenUiHtmlEdit(typed, typed - "remove" + ("answer" to GenUiValue.of(true))).applyTo(saved)
        assertEquals(saved - "remove" + ("answer" to GenUiValue.of(true)), submitted)
        assertEquals(submitted, GenUiHtmlEdit(typed, typed).applyTo(submitted))
    }

    @Test
    fun `GenUI accepts chart labels wider than the available space`() {
        assertEquals(0f, chartTextLeft(80f, 320, 160f))
        assertEquals(60f, chartTextLeft(80f, 40, 160f))
    }

    @Test
    fun `sandbox document injects strict CSP, theme CSS tokens, and window kettuGenUi bridge`() {
        val lightDoc = buildSandboxedGenUiDocument(
            rawHtml = "<div id='app'>Hi</div>",
            colors = LightYuyuColors,
            initialStateJson = """{"step":1}""",
            readOnly = false,
        )
        assertTrue(lightDoc.contains("Content-Security-Policy"))
        assertTrue(lightDoc.contains("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"))
        assertTrue(lightDoc.contains("color-scheme: light"))
        assertTrue(lightDoc.contains("window.kettuGenUi = bridge"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.saveState"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.submit"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.dismiss"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.resize"))
        assertTrue(lightDoc.contains("readOnly: false"))

        val darkDoc = buildSandboxedGenUiDocument(
            rawHtml = "<!doctype html><html><head><title>App</title></head><body><main/></body></html>",
            colors = DarkYuyuColors,
            initialStateJson = "{}",
            readOnly = true,
        )
        assertTrue(darkDoc.contains("color-scheme: dark"))
        assertTrue(darkDoc.contains("readOnly: true"))
        assertTrue(darkDoc.contains("<title>App</title>"))
        assertTrue(darkDoc.contains("font-family: ${ThemeFontPreference.Default.toCssFontFamily()};"))

        val serifDoc = buildSandboxedGenUiDocument(
            rawHtml = "<div>Serif preview</div>",
            colors = LightYuyuColors,
            initialStateJson = "{}",
            readOnly = false,
            fontPreference = ThemeFontPreference.Serif,
        )
        assertTrue(serifDoc.contains("font-family: ${ThemeFontPreference.Serif.toCssFontFamily()};"))
        assertTrue(serifDoc.contains("serif"))

        val monoDoc = buildSandboxedGenUiDocument(
            rawHtml = "<div>Mono preview</div>",
            colors = LightYuyuColors,
            initialStateJson = "{}",
            readOnly = false,
            fontPreference = ThemeFontPreference.Monospace,
        )
        assertTrue(monoDoc.contains("font-family: ${ThemeFontPreference.Monospace.toCssFontFamily()};"))
    }

    @Test
    fun `sandbox document places CSP and bridge outside leading HTML comments`() {
        val commented = "<!-- <head> -->\n<html><head><title>Card</title></head><body><button>OK</button></body></html>"
        val doc = buildSandboxedGenUiDocument(
            rawHtml = commented,
            colors = LightYuyuColors,
            initialStateJson = """{"v":1}""",
            readOnly = false,
        )
        val commentEnd = doc.indexOf("-->")
        val cspIndex = doc.indexOf("Content-Security-Policy")
        val bridgeIndex = doc.indexOf("window.kettuGenUi = bridge")
        assertTrue(commentEnd >= 0)
        assertTrue(cspIndex > commentEnd, "CSP meta must not be placed inside a leading HTML comment")
        assertTrue(bridgeIndex > commentEnd, "Bridge script must not be placed inside a leading HTML comment")
        assertTrue(doc.contains("frame-src 'none'"))
        assertTrue(doc.contains("object-src 'none'"))
    }

    @Test
    fun `GenUI interception serves only the card root document and inline schemes`() {
        val host = buildGenUiSandboxHost("entry-1")
        assertEquals(
            GenUiInterceptDecision.SERVE_DOCUMENT,
            planGenUiIntercept("https", host, -1, "/", host),
        )
        assertEquals(
            GenUiInterceptDecision.PASS_THROUGH,
            planGenUiIntercept("data", null, -1, null, host),
        )
        assertEquals(
            GenUiInterceptDecision.PASS_THROUGH,
            planGenUiIntercept("blob", null, -1, null, host),
        )
        assertEquals(
            GenUiInterceptDecision.BLOCK,
            planGenUiIntercept("https", host, -1, "/other", host),
        )
        assertEquals(
            GenUiInterceptDecision.BLOCK,
            planGenUiIntercept("https", buildGenUiSandboxHost("entry-2"), -1, "/", host),
        )
        assertEquals(
            GenUiInterceptDecision.BLOCK,
            planGenUiIntercept("https", "example.com", -1, "/x.png", host),
        )
        assertEquals(
            GenUiInterceptDecision.BLOCK,
            planGenUiIntercept("file", "", -1, "/etc/hosts", host),
        )
    }

    @Test
    fun `user gesture gate requires genuine tap, allows script-processed clicks, and rejects scrolls or unprompted calls`() {
        var now = 1_000L
        val gate = GenUiUserGestureGate(activationWindowMs = 5_000L, nowMs = { now })

        // Unprompted submit/dismiss on load is blocked.
        assertFalse(gate.isActive())
        assertFalse(gate.consumeIfActive())

        // Vertical scroll drag exceeding touchSlop does not arm the gate.
        gate.onTouchDown(100f, 100f)
        gate.onTouchMove(100f, 160f, touchSlopPx = 24f)
        gate.onTouchUp(100f, 160f, touchSlopPx = 24f)
        assertFalse(gate.consumeIfActive())

        // Cancelled touch (parent list intercepted scroll) does not arm the gate.
        gate.onTouchDown(100f, 100f)
        gate.onTouchCancel()
        gate.onTouchUp(100f, 100f, touchSlopPx = 24f)
        assertFalse(gate.consumeIfActive())

        // Multi-touch gesture does not arm the gate.
        gate.onTouchDown(100f, 100f)
        gate.onPointerDown()
        gate.onTouchUp(100f, 100f, touchSlopPx = 24f)
        assertFalse(gate.consumeIfActive())

        // Genuine tap with minor finger jitter arms the gate and succeeds after async script handling.
        gate.onTouchDown(120f, 200f)
        gate.onTouchMove(124f, 205f, touchSlopPx = 24f)
        gate.onTouchUp(124f, 205f, touchSlopPx = 24f)
        assertTrue(gate.isActive())
        now += 350L // Script validates / animates before calling kettuGenUi.submit(...)
        assertTrue(gate.consumeIfActive())
        // Single tap is consumed after one submit/dismiss.
        assertFalse(gate.consumeIfActive())

        // Stale tap past the activation window expires.
        gate.onTouchDown(120f, 200f)
        gate.onTouchUp(120f, 200f, touchSlopPx = 24f)
        now += 5_001L
        assertFalse(gate.consumeIfActive())

        // Explicit keyboard / accessibility activation arms the gate, and reset() clears it on reload.
        gate.recordExplicitActivation()
        assertTrue(gate.isActive())
        gate.reset()
        assertFalse(gate.consumeIfActive())
        gate.recordExplicitActivation()
        assertTrue(gate.consumeIfActive())
    }

    @Test
    fun `soft keyboard editor action, Enter key, and committed newline allow one submit after tap window expires while ordinary typing does not`() {
        var now = 1_000L
        val gate = GenUiUserGestureGate(activationWindowMs = 5_000L, nowMs = { now })

        // User taps the text input to focus it, then types for more than 5 seconds.
        gate.onTouchDown(100f, 150f)
        gate.onTouchUp(100f, 150f, touchSlopPx = 24f)
        now += 6_000L
        assertFalse(gate.isActive(), "Focus tap must have expired after >5s of typing")

        // Ordinary letter/word/space typing via InputConnection does not arm the gate.
        val dummyConnection = Proxy.newProxyInstance(
            InputConnection::class.java.classLoader,
            arrayOf(InputConnection::class.java),
        ) { _, method, _ ->
            when (method.returnType) {
                Boolean::class.javaPrimitiveType -> true
                Int::class.javaPrimitiveType -> 0
                else -> null
            }
        } as InputConnection
        val wrapped = GenUiGestureInputConnection(dummyConnection, gate)

        wrapped.commitText("hello", 1)
        wrapped.commitText(" ", 1)
        wrapped.commitText("world", 1)
        gate.onImeKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_A)
        gate.onImeKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_A)
        gate.onImeKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SPACE)
        gate.onImeKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SPACE)
        wrapped.performEditorAction(EditorInfo.IME_ACTION_NONE)
        assertFalse(gate.isActive(), "Ordinary typing must not arm submit")
        assertFalse(gate.consumeIfActive())

        // Pressing Go on the soft keyboard after >5s of typing allows one submit.
        wrapped.performEditorAction(EditorInfo.IME_ACTION_GO)
        assertTrue(gate.consumeIfActive(), "Editor action Go must allow one submit")
        assertFalse(gate.consumeIfActive(), "Second submit without a new action must be refused")

        // Pressing Send / Done also allows one submit each.
        wrapped.performEditorAction(EditorInfo.IME_ACTION_SEND)
        assertTrue(gate.consumeIfActive())
        assertFalse(gate.consumeIfActive())

        wrapped.performEditorAction(EditorInfo.IME_ACTION_DONE)
        assertTrue(gate.consumeIfActive())
        assertFalse(gate.consumeIfActive())

        // Soft-keyboard Enter key pair (DOWN then UP): form submits on DOWN, UP does not re-arm.
        gate.onImeKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, repeatCount = 0)
        assertTrue(gate.consumeIfActive(), "IME Enter ACTION_DOWN must allow submit on keydown/form submit")
        gate.onImeKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER)
        assertFalse(gate.consumeIfActive(), "Matching ACTION_UP must not re-arm a second submit")

        // Repeated key-hold events do not re-arm.
        gate.onImeKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, repeatCount = 1)
        assertFalse(gate.consumeIfActive())

        // Numpad Enter allows one submit.
        gate.onImeKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_NUMPAD_ENTER)
        assertTrue(gate.consumeIfActive())
        gate.onImeKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_NUMPAD_ENTER)
        assertFalse(gate.consumeIfActive())

        // Committed newline ("\n") allows one submit; second submit is refused.
        wrapped.commitText("\n", 1)
        assertTrue(gate.consumeIfActive(), "Committed newline must allow one submit")
        assertFalse(gate.consumeIfActive(), "Second submit after newline without new action must be refused")

        // Ordinary typing again after submit still does not arm the gate.
        wrapped.commitText("more text", 1)
        assertFalse(gate.consumeIfActive())
    }

    @Test
    fun `waiting GenUi ThreadRequest supports dismiss without biometric allow prompt`() {
        val entry = GenUiEntry(
            id = "g-wait",
            mode = GenUiMode.SPEC,
            title = "Deploy Check",
            status = GenUiStatus.WAITING,
        )
        val req = ThreadRequest.GenUi(entry)
        assertNotNull(answerCall("sess-1", req, "dismiss", emptyMap()))
        assertNull(answerCall("sess-1", req, "unknown", emptyMap()))
        assertFalse(answerAllows(req, "dismiss", emptyMap()))
    }

    @Test
    fun `all GenUI UI labels translate cleanly in Simplified Chinese and English`() {
        val prev = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("交互界面", YuyuStrings.t("Interactive UI"))
            assertEquals("等待中", YuyuStrings.t("Waiting"))
            assertEquals("已提交", YuyuStrings.t("Submitted"))
            assertEquals("已忽略", YuyuStrings.t("Dismissed"))
            assertEquals("查看参数", YuyuStrings.t("View params"))
            assertEquals("隐藏参数", YuyuStrings.t("Hide params"))
            assertEquals("存为产物", YuyuStrings.t("Save as Artifact"))
            assertEquals("打开产物", YuyuStrings.t("Open Artifact"))
            assertEquals("定位到卡片", YuyuStrings.t("Jump to card"))

            YuyuStrings.currentLocale = "en"
            assertEquals("Interactive UI", YuyuStrings.t("Interactive UI"))
            assertEquals("Save as Artifact", YuyuStrings.t("Save as Artifact"))
        } finally {
            YuyuStrings.currentLocale = prev
        }
    }
}
