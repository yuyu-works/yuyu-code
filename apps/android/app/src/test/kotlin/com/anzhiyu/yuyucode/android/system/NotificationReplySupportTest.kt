package com.anzhiyu.yuyucode.android.system

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PendingQuestion
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.android.widget.WidgetSessionItem
import com.anzhiyu.yuyucode.android.widget.resolveWidgetSessionApproval
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.YuyuNotificationSoundScenario
import com.anzhiyu.yuyucode.kit.push.AttentionParts
import com.anzhiyu.yuyucode.kit.push.HostAttention
import java.io.File

class NotificationReplySupportTest {

    @Test
    fun `parses typed inline reply trimming whitespace and rejecting blanks`() {
        assertEquals(
            QuestionAnswer(question = 0, choices = emptyList(), text = "Monday, with a setting to change it"),
            NotificationReplySupport.parseQuestionTextReply("  Monday, with a setting to change it \n"),
        )
        assertNull(NotificationReplySupport.parseQuestionTextReply("   \n\t  "))
        assertNull(NotificationReplySupport.parseQuestionTextReply(null))
    }

    @Test
    fun `parses option choice index and rejects negative indices`() {
        assertEquals(
            QuestionAnswer(question = 0, choices = listOf(1), text = null),
            NotificationReplySupport.parseQuestionChoiceReply(1),
        )
        assertNull(NotificationReplySupport.parseQuestionChoiceReply(-1))
    }

    @Test
    fun `exposes concise option names alongside inline reply and hides non-concise or multi-select options`() {
        val concise = NotificationReplySupport.fromPendingQuestions(
            requestId = "q-1",
            questions = listOf(
                PendingQuestion(
                    header = "Week start",
                    question = "Should a week start on Monday or Sunday?",
                    options = listOf(
                        PendingQuestion.Choice("Monday"),
                        PendingQuestion.Choice("Sunday"),
                    ),
                    allowsText = true,
                ),
            ),
        )!!
        val conciseActions = NotificationReplySupport.resolveQuestionActions(concise, showsDetails = true)
        assertEquals(listOf("Monday", "Sunday"), conciseActions.optionActions.map { it.label })
        assertTrue(conciseActions.showTextReply)
        assertFalse(conciseActions.showOpenAction)

        // Hidden details never expose options or inline reply.
        val redacted = NotificationReplySupport.resolveQuestionActions(concise, showsDetails = false)
        assertFalse(redacted.hasAnyAction)

        // Long option labels fall back to Reply + Open rather than truncating labels.
        val verbose = NotificationReplySupport.fromPendingQuestions(
            requestId = "q-2",
            questions = listOf(
                PendingQuestion(
                    header = "Strategy",
                    question = "How should migrations run?",
                    options = listOf(
                        PendingQuestion.Choice("Run every migration inside a single transaction"),
                        PendingQuestion.Choice("Split into separate files"),
                    ),
                ),
            ),
        )!!
        val verboseActions = NotificationReplySupport.resolveQuestionActions(verbose, showsDetails = true)
        assertTrue(verboseActions.optionActions.isEmpty())
        assertTrue(verboseActions.showTextReply)
        assertTrue(verboseActions.showOpenAction)

        // Multi-select, multi-question, and secret prompts route into the app instead of inline reply.
        val multiSelect = NotificationReplySupport.fromPendingQuestions(
            requestId = "q-3",
            questions = listOf(
                PendingQuestion(
                    header = "Targets",
                    question = "Select platforms",
                    multiSelect = true,
                    options = listOf(PendingQuestion.Choice("iOS"), PendingQuestion.Choice("Android")),
                ),
            ),
        )!!
        assertFalse(NotificationReplySupport.resolveQuestionActions(multiSelect, showsDetails = true).hasAnyAction)

        val secret = NotificationReplySupport.fromPendingQuestions(
            requestId = "q-4",
            questions = listOf(
                PendingQuestion(header = "Token", question = "Enter API key", secret = true),
            ),
        )!!
        assertFalse(NotificationReplySupport.resolveQuestionActions(secret, showsDetails = true).hasAnyAction)

        val multiQuestion = NotificationReplySupport.fromPendingQuestions(
            requestId = "q-5",
            questions = listOf(
                PendingQuestion(header = "Q1", question = "First?"),
                PendingQuestion(header = "Q2", question = "Second?"),
            ),
        )!!
        assertFalse(NotificationReplySupport.resolveQuestionActions(multiQuestion, showsDetails = true).hasAnyAction)
    }

    @Test
    fun `infers question options from attention summary and ignores normal permission summaries`() {
        val inferred = NotificationReplySupport.inferQuestionFromAttentionBody(
            requestId = "req-q1",
            body = "Asks: Should a week start on Monday or Sunday?\n1. Monday  2. Sunday",
        )!!
        assertEquals("req-q1", inferred.requestId)
        assertEquals(listOf("Monday", "Sunday"), inferred.options.map { it.label })
        assertTrue(inferred.allowsTextReply)

        val freeText = NotificationReplySupport.inferQuestionFromAttentionBody(
            requestId = "req-q2",
            body = "询问：这个分支希望命名为什么？",
        )!!
        assertTrue(freeText.options.isEmpty())
        assertTrue(freeText.allowsTextReply)

        assertNull(
            NotificationReplySupport.inferQuestionFromAttentionBody(
                requestId = "req-perm",
                body = "Wants to run pnpm test",
            ),
        )
    }

    @Test
    fun `orders permission notification buttons Deny first then Allow once or Open`() {
        val allowOnce = HostAttention.AllowOnce(requestId = "req-1", optionId = "allow")

        val standard = NotificationReplySupport.resolvePermissionActions(
            allowOnce = allowOnce,
            denyRequestId = "req-1",
            showsDetails = true,
            isDestructive = false,
            requireBiometricForAllow = false,
        )
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.ALLOW_ONCE), standard.orderedActions)
        assertEquals(allowOnce, standard.allowOnce)

        val destructive = NotificationReplySupport.resolvePermissionActions(
            allowOnce = allowOnce,
            denyRequestId = "req-1",
            showsDetails = true,
            isDestructive = true,
            requireBiometricForAllow = false,
        )
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), destructive.orderedActions)
        assertNull(destructive.allowOnce)

        val biometric = NotificationReplySupport.resolvePermissionActions(
            allowOnce = allowOnce,
            denyRequestId = "req-1",
            showsDetails = true,
            isDestructive = false,
            requireBiometricForAllow = true,
        )
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), biometric.orderedActions)
        assertNull(biometric.allowOnce)

        val hidden = NotificationReplySupport.resolvePermissionActions(
            allowOnce = allowOnce,
            denyRequestId = "req-1",
            showsDetails = false,
            isDestructive = false,
            requireBiometricForAllow = false,
        )
        assertEquals(listOf(PermissionActionKind.DENY), hidden.orderedActions)
        assertNull(hidden.allowOnce)
    }

    @Test
    fun `live update multi-waiting card preserves Deny and Allow once for lead request alongside View all requests`() {
        val reducer = LiveUpdateReducer()
        val now = 1_700_000_000_000L
        val leadAllow = HostAttention.AllowOnce(requestId = "req-lead", optionId = "allow")
        val state = reducer.reduce(
            sessions = listOf(
                LiveSessionSnapshot(
                    hostId = "mac",
                    hostName = "MacBook Pro",
                    sessionId = "s1",
                    agentId = "claude-code",
                    agentName = "Claude Code",
                    title = "Fix midnight streak reset",
                    status = SessionStatus.AWAITING_PERMISSION,
                    permissionCount = 2,
                    turnStartedAtMs = now - 60_000L,
                    pendingApproval = LivePendingApproval(
                        allowOnce = leadAllow,
                        summary = "pnpm test",
                    ),
                ),
                LiveSessionSnapshot(
                    hostId = "box",
                    hostName = "build-box",
                    sessionId = "s2",
                    agentId = "claude-code",
                    agentName = "Claude Code",
                    title = "Apply the D1 migration",
                    status = SessionStatus.AWAITING_PERMISSION,
                    permissionCount = 1,
                    turnStartedAtMs = now - 30_000L,
                ),
            ),
            appInForeground = false,
            showLockScreenDetails = true,
            nowMs = now,
        )

        assertEquals(LiveUpdatePhase.WAITING, state.phase)
        assertEquals(3, state.waitingRequestCount)
        assertEquals(leadAllow, state.leadAllowOnce)

        val actions = resolveLiveNotificationActions(state) as LiveNotificationActionsSpec.Approval
        assertEquals("req-lead", actions.requestId)
        assertEquals("allow", actions.optionId)
        assertTrue(actions.allowOnceEnabled)
        assertFalse(actions.openActionEnabled)
        assertTrue(actions.openOverviewEnabled)

        val biometricActions = resolveLiveNotificationActions(state.copy(requireBiometricForAllow = true))
            as LiveNotificationActionsSpec.Approval
        assertFalse(biometricActions.allowOnceEnabled)
        assertTrue(biometricActions.openActionEnabled)
        assertTrue(biometricActions.openOverviewEnabled)

        assertEquals(LiveNotificationActionsSpec.None, resolveLiveNotificationActions(state.copy(redacted = true)))
    }

    @Test
    fun `app lock alone withholds Allow once across notifications, Live Updates, and widgets, and withholds question quick replies`() {
        // Pure helper covers all 4 combinations of (appLockEnabled, requireBiometricForAllow).
        assertFalse(NotificationReplySupport.blocksExternalAllow(appLockEnabled = false, requireBiometricForAllow = false))
        assertTrue(NotificationReplySupport.blocksExternalAllow(appLockEnabled = true, requireBiometricForAllow = false))
        assertTrue(NotificationReplySupport.blocksExternalAllow(appLockEnabled = false, requireBiometricForAllow = true))
        assertTrue(NotificationReplySupport.blocksExternalAllow(appLockEnabled = true, requireBiometricForAllow = true))
        assertTrue(NotificationReplySupport.blocksExternalQuestionReply(appLockEnabled = true))
        assertFalse(NotificationReplySupport.blocksExternalQuestionReply(appLockEnabled = false))

        // 1. Standard approval notification with App Lock ON and confirmApprovals OFF: Deny + Open, no Allow once.
        val allowOnce = HostAttention.AllowOnce(requestId = "req-lock", optionId = "allow")
        val lockedNotif = NotificationReplySupport.resolvePermissionActions(
            allowOnce = allowOnce,
            denyRequestId = "req-lock",
            showsDetails = true,
            isDestructive = false,
            requireBiometricForAllow = false,
            appLockEnabled = true,
        )
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), lockedNotif.orderedActions)
        assertNull(lockedNotif.allowOnce)
        assertEquals("req-lock", lockedNotif.denyRequestId)

        // 2. Question notification with App Lock ON: no option buttons, no inline reply, Open only.
        val question = NotificationReplySupport.fromPendingQuestions(
            requestId = "q-lock",
            questions = listOf(
                PendingQuestion(
                    header = "Branch",
                    question = "Keep branch?",
                    options = listOf(PendingQuestion.Choice("Yes"), PendingQuestion.Choice("No")),
                    allowsText = true,
                ),
            ),
        )!!
        val lockedQuestion = NotificationReplySupport.resolveQuestionActions(
            spec = question,
            showsDetails = true,
            appLockEnabled = true,
        )
        assertTrue(lockedQuestion.optionActions.isEmpty())
        assertFalse(lockedQuestion.showTextReply)
        assertTrue(lockedQuestion.showOpenAction)

        // 3. Live Updates with App Lock ON and confirmApprovals OFF: Deny + Open, no Allow once.
        val reducer = LiveUpdateReducer()
        val now = 1_700_000_000_000L
        val liveState = reducer.reduce(
            sessions = listOf(
                LiveSessionSnapshot(
                    hostId = "mac",
                    hostName = "MacBook Pro",
                    sessionId = "s1",
                    agentId = "claude-code",
                    agentName = "Claude Code",
                    title = "Run checks",
                    status = SessionStatus.AWAITING_PERMISSION,
                    permissionCount = 1,
                    turnStartedAtMs = now - 10_000L,
                    pendingApproval = LivePendingApproval(allowOnce = allowOnce, summary = "pnpm test"),
                ),
            ),
            appInForeground = false,
            showLockScreenDetails = true,
            nowMs = now,
            requireBiometricForAllow = false,
            appLockEnabled = true,
        )
        val liveActions = resolveLiveNotificationActions(liveState) as LiveNotificationActionsSpec.Approval
        assertEquals("req-lock", liveActions.requestId)
        assertFalse(liveActions.allowOnceEnabled)
        assertTrue(liveActions.openActionEnabled)

        // 4. Glance widget with App Lock ON and confirmApprovals OFF: Deny allowed, Allow once blocked.
        PendingWidgetApprovalCache.clear()
        val widgetItem = WidgetSessionItem(
            title = "Run checks",
            hostName = "MacBook Pro",
            waiting = true,
            hostId = "mac",
            sessionId = "s1",
            summary = "pnpm test",
            requestId = "req-lock",
            allowOptionId = "allow",
            requireBiometricForAllow = false,
            appLockEnabled = true,
        )
        val widgetApproval = resolveWidgetSessionApproval(widgetItem)
        assertTrue(widgetApproval.canQuickDeny)
        assertFalse(widgetApproval.canQuickAllowOnce)
        assertTrue(widgetApproval.blocksQuickAllow)

        // Even a stale snapshot item with appLockEnabled = false is blocked when liveAppLockEnabled = true.
        val staleWidgetApproval = resolveWidgetSessionApproval(
            widgetItem.copy(appLockEnabled = false),
            liveAppLockEnabled = true,
        )
        assertTrue(staleWidgetApproval.canQuickDeny)
        assertFalse(staleWidgetApproval.canQuickAllowOnce)
    }

    @Test
    fun `receiver re-checks App Lock and approval verification on stale notifications and always allows Deny`() {
        assertEquals(
            NotificationActionDisposition.OPEN_APP,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_ALLOW_ONCE,
                appLockEnabled = true,
                requireBiometricForAllow = false,
            ),
        )
        assertEquals(
            NotificationActionDisposition.OPEN_APP,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_ALLOW_ONCE,
                appLockEnabled = false,
                requireBiometricForAllow = true,
            ),
        )
        assertEquals(
            NotificationActionDisposition.SEND,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_ALLOW_ONCE,
                appLockEnabled = false,
                requireBiometricForAllow = false,
            ),
        )
        assertEquals(
            NotificationActionDisposition.SEND,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_DENY,
                appLockEnabled = true,
                requireBiometricForAllow = true,
            ),
        )
        assertEquals(
            NotificationActionDisposition.OPEN_APP,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_QUESTION_CHOICE,
                appLockEnabled = true,
                requireBiometricForAllow = false,
            ),
        )
        assertEquals(
            NotificationActionDisposition.OPEN_APP,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_QUESTION_REPLY,
                appLockEnabled = true,
                requireBiometricForAllow = false,
            ),
        )
        assertEquals(
            NotificationActionDisposition.SEND,
            resolveNotificationActionDisposition(
                action = YuyuNotificationManager.ACTION_QUESTION_REPLY,
                appLockEnabled = false,
                requireBiometricForAllow = true,
            ),
        )

        // Source guard: NotificationActionReceiver.onReceive checks resolveNotificationActionDisposition
        // before dispatching question or quick-allow answers.
        val mgr = File("src/main/kotlin/com/anzhiyu/yuyucode/android/system/YuyuNotificationManager.kt")
        assertTrue(mgr.isFile)
        val text = mgr.readText()
        val recvStart = text.indexOf("class NotificationActionReceiver")
        assertTrue(recvStart >= 0)
        val recvBody = text.substring(recvStart)
        val gateIdx = recvBody.indexOf("resolveNotificationActionDisposition(")
        val questionIdx = recvBody.indexOf("dispatchQuestionAnswer(")
        val quickIdx = recvBody.indexOf("onQuickAnswer")
        assertTrue(gateIdx >= 0, "NotificationActionReceiver must call resolveNotificationActionDisposition")
        assertTrue(gateIdx < questionIdx, "App Lock gate must run before dispatchQuestionAnswer")
        assertTrue(gateIdx < recvBody.indexOf("val allow ="), "App Lock gate must run before Allow dispatch")
        assertTrue(quickIdx >= 0)
    }

    @Test
    fun `disposition matrix across Android versions and lock switches never sends Allow when locked and avoids Android 12 trampolines`() {
        val preAndroid12 = 30
        val android12 = 31
        val android14 = 34

        // All 4 combinations of (appLockEnabled, requireBiometricForAllow) for ACTION_ALLOW_ONCE.
        assertEquals(
            NotificationActionDisposition.SEND,
            resolveNotificationActionDisposition(YuyuNotificationManager.ACTION_ALLOW_ONCE, false, false, preAndroid12),
        )
        assertEquals(
            NotificationActionDisposition.SEND,
            resolveNotificationActionDisposition(YuyuNotificationManager.ACTION_ALLOW_ONCE, false, false, android12),
        )

        for ((lockOn, verifyOn) in listOf(true to false, false to true, true to true)) {
            assertEquals(
                NotificationActionDisposition.OPEN_APP,
                resolveNotificationActionDisposition(YuyuNotificationManager.ACTION_ALLOW_ONCE, lockOn, verifyOn, preAndroid12),
                "Pre-Android 12 should open app for lock=$lockOn verify=$verifyOn",
            )
            assertEquals(
                NotificationActionDisposition.NOTIFY_OPEN_IN_APP,
                resolveNotificationActionDisposition(YuyuNotificationManager.ACTION_ALLOW_ONCE, lockOn, verifyOn, android12),
                "Android 12 should prompt in notification for lock=$lockOn verify=$verifyOn",
            )
            assertEquals(
                NotificationActionDisposition.NOTIFY_OPEN_IN_APP,
                resolveNotificationActionDisposition(YuyuNotificationManager.ACTION_ALLOW_ONCE, lockOn, verifyOn, android14),
                "Android 14 should prompt in notification for lock=$lockOn verify=$verifyOn",
            )
        }

        // Question quick replies are gated by App Lock across all versions and never SEND when App Lock is ON.
        for (qAction in listOf(YuyuNotificationManager.ACTION_QUESTION_REPLY, YuyuNotificationManager.ACTION_QUESTION_CHOICE)) {
            assertEquals(
                NotificationActionDisposition.SEND,
                resolveNotificationActionDisposition(qAction, false, false, android12),
            )
            assertEquals(
                NotificationActionDisposition.SEND,
                resolveNotificationActionDisposition(qAction, false, true, android12),
            )
            for (verifyOn in listOf(false, true)) {
                assertEquals(
                    NotificationActionDisposition.OPEN_APP,
                    resolveNotificationActionDisposition(qAction, true, verifyOn, preAndroid12),
                )
                assertEquals(
                    NotificationActionDisposition.NOTIFY_OPEN_IN_APP,
                    resolveNotificationActionDisposition(qAction, true, verifyOn, android12),
                )
                assertEquals(
                    NotificationActionDisposition.NOTIFY_OPEN_IN_APP,
                    resolveNotificationActionDisposition(qAction, true, verifyOn, android14),
                )
            }
        }

        // Deny is never blocked under any combination or Android version.
        for (sdk in listOf(preAndroid12, android12, android14)) {
            for (lockOn in listOf(false, true)) {
                for (verifyOn in listOf(false, true)) {
                    assertEquals(
                        NotificationActionDisposition.SEND,
                        resolveNotificationActionDisposition(YuyuNotificationManager.ACTION_DENY, lockOn, verifyOn, sdk),
                    )
                }
            }
        }

        // Source guard: NOTIFY_OPEN_IN_APP posts showAnswerNotSent and returns before dispatch/dismiss.
        val mgr = File("src/main/kotlin/com/anzhiyu/yuyucode/android/system/YuyuNotificationManager.kt").readText()
        val recvBody = mgr.substringAfter("class NotificationActionReceiver")
        val notifyBranch = recvBody
            .substringAfter("NotificationActionDisposition.NOTIFY_OPEN_IN_APP ->")
            .substringBefore("NotificationActionDisposition.SEND ->")
        assertTrue("showAnswerNotSent(" in notifyBranch)
        assertTrue("return" in notifyBranch)
        assertFalse("startActivity(" in notifyBranch)
        assertFalse("dismissNotificationAfterAction(" in notifyBranch)
    }

    private fun pendingQuestionRequest(
        requestId: String,
        question: String,
        options: List<String> = listOf("Monday", "Sunday"),
    ): ThreadRequest.Questions {
        val parsedOptions = options.map { PendingQuestion.Choice(it) }
        val q = PendingQuestion(
            header = "Choice",
            question = question,
            options = parsedOptions,
            allowsText = true,
        )
        val perm = PendingPermission(
            requestId = requestId,
            questions = listOf(q),
        )
        val tool = ToolEntry(
            id = "tool-$requestId",
            title = question,
            permission = perm,
        )
        return ThreadRequest.Questions(tool = tool, permission = perm, questions = listOf(q))
    }

    @Test
    fun `a forwarded bare prompt can gain both actions when its unique question arrives`() {
        val notice = HostAttention(HostAttention.Kind.PERMISSION, "s", "Theme", "Which color?")
        val other = pendingQuestionRequest("old", "Which icon?")
        val question = pendingQuestionRequest("q", notice.body, listOf("Red", "Blue"))
        fun match(vararg requests: ThreadRequest) =
            NotificationReplySupport.matchAttentionQuestion(notice, requests.toList())
        assertNull(match())
        assertNull(match(other))
        val found = requireNotNull(match(other, question))
        assertEquals("q", found.permission.requestId)
        val spec = requireNotNull(NotificationReplySupport.fromPendingQuestions("q", found.questions))
        val actions = NotificationReplySupport.resolveQuestionActions(spec, showsDetails = true)
        assertEquals(listOf("Red", "Blue"), actions.optionActions.map { it.label })
        assertTrue(actions.showTextReply)
        assertFalse(NotificationReplySupport.resolveQuestionActions(spec, showsDetails = false).hasAnyAction)
        val locked = NotificationReplySupport.resolveQuestionActions(spec, true, appLockEnabled = true)
        assertTrue(locked.showOpenAction && locked.optionActions.isEmpty() && !locked.showTextReply)
        val secret = question.copy(questions = listOf(question.questions.single().copy(secret = true)))
        val hidden = requireNotNull(NotificationReplySupport.fromPendingQuestions("q", requireNotNull(match(secret)).questions))
        assertFalse(NotificationReplySupport.resolveQuestionActions(hidden, true).hasAnyAction)
        assertNull(match(question, pendingQuestionRequest("q2", notice.body, listOf("Yellow"))))
        assertNull(match(pendingQuestionRequest("spaces", "Which  color?")))
        val headerOnly = question.questions.single().copy(header = notice.body, question = "")
        assertNull(match(question.copy(questions = listOf(headerOnly))))
        assertNull(NotificationReplySupport.matchAttentionQuestion(notice.copy(body = "Which…"), listOf(question)))
        val literal = pendingQuestionRequest("literal", "Question: Which color?")
        val prefixed = notice.copy(body = "Question: Which color?")
        assertEquals(literal, NotificationReplySupport.matchAttentionQuestion(prefixed, listOf(question, literal)))
    }

    @Test
    fun `a bare prompt can wait for a question but never borrow the survivor of a duplicate pair`() {
        val notice = HostAttention(HostAttention.Kind.PERMISSION, "s", "Theme", "Which color?")
        val first = pendingQuestionRequest("first", notice.body)
        val second = pendingQuestionRequest("second", notice.body)
        fun pending() = YuyuNotificationManager.PendingQuestionNotice(
            notice, "Studio", "Theme", notice.body, true, null, YuyuNotificationSoundScenario.APPROVAL,
        )
        val late = pending()
        assertNull(late.match(emptyList()))
        assertEquals(first, late.match(listOf(first)))
        val ambiguous = pending()
        assertNull(ambiguous.match(listOf(first, second)))
        assertNull(ambiguous.match(listOf(second)))
        assertEquals(second, pending().match(listOf(second)))
    }

    @Test
    fun `a forwarded question id works without a prefix and cannot fall back to another request`() {
        val notice = HostAttention(HostAttention.Kind.PERMISSION, "s", "Theme", "Which color?", denyRequestId = "q")
        val other = pendingQuestionRequest("old", notice.body)
        val question = pendingQuestionRequest("q", notice.body)
        val both = listOf(other, question)
        assertNull(NotificationReplySupport.matchAttentionQuestion(notice, listOf(other)))
        assertEquals(question, NotificationReplySupport.matchAttentionQuestion(notice, both))
        assertNull(NotificationReplySupport.matchAttentionQuestion(notice, both + question))
        assertNull(NotificationReplySupport.matchAttentionQuestion(notice.copy(parts = AttentionParts.Run("pwd")), both))
        assertNull(NotificationReplySupport.matchAttentionQuestion(notice.copy(risk = PermissionRisk.DESTRUCTIVE), both))
        val allow = notice.copy(allowOnce = HostAttention.AllowOnce("q", "once"))
        assertNull(NotificationReplySupport.matchAttentionQuestion(allow, both))
    }

    @Test
    fun `matches attention question only to the waiting request whose text the notification shows`() {
        val q1 = pendingQuestionRequest(
            requestId = "req-q1",
            question = "Should a week start on Monday or Sunday?",
            options = listOf("Monday", "Sunday"),
        )
        val q2 = pendingQuestionRequest(
            requestId = "req-q2",
            question = "Use tabs or spaces?",
            options = listOf("Tabs", "Spaces"),
        )
        val attentionQ1 = HostAttention(
            kind = HostAttention.Kind.PERMISSION,
            sessionId = "s-1",
            title = "Calendar setup",
            body = "Asks: Should a week start on Monday or Sunday?\n1. Monday  2. Sunday",
            parts = AttentionParts.Ask("Should a week start on Monday or Sunday?"),
        )
        val attentionQ2 = HostAttention(
            kind = HostAttention.Kind.PERMISSION,
            sessionId = "s-1",
            title = "Calendar setup",
            body = "Asks: Use tabs or spaces?\n1. Tabs  2. Spaces",
            parts = AttentionParts.Ask("Use tabs or spaces?"),
        )

        assertTrue(NotificationReplySupport.isQuestionAttention(attentionQ1))

        // First question arrives before sessions.requests returns: no match yet.
        assertNull(NotificationReplySupport.matchAttentionQuestion(attentionQ1, emptyList()))

        // Once sessions.requests returns q1, q1 resolves with its exact requestId and options.
        val matchedQ1 = NotificationReplySupport.matchAttentionQuestion(attentionQ1, listOf(q1))
        assertEquals("req-q1", matchedQ1?.permission?.requestId)
        val specQ1 = NotificationReplySupport.fromPendingQuestions(matchedQ1!!.permission.requestId, matchedQ1.questions)!!
        val actionsQ1 = NotificationReplySupport.resolveQuestionActions(specQ1, showsDetails = true)
        assertEquals(listOf("Monday", "Sunday"), actionsQ1.optionActions.map { it.label })
        assertTrue(actionsQ1.showTextReply)

        // Second question arrives while only stale q1 is cached: must NOT borrow q1's requestId or options!
        assertNull(NotificationReplySupport.matchAttentionQuestion(attentionQ2, listOf(q1)))

        // Once q2 is read, attentionQ2 matches q2 even if q1 is still in the list.
        val matchedQ2 = NotificationReplySupport.matchAttentionQuestion(attentionQ2, listOf(q1, q2))
        assertEquals("req-q2", matchedQ2?.permission?.requestId)
    }

    @Test
    fun `matches question without AttentionParts and refuses ambiguous duplicate questions or tool permissions`() {
        val q1 = pendingQuestionRequest("req-1", "Which color do you prefer?", listOf("Red", "Blue"))
        val q1Dup = pendingQuestionRequest("req-2", "Which color do you prefer?", listOf("Red", "Blue"))
        val legacyAttention = HostAttention(
            kind = HostAttention.Kind.PERMISSION,
            sessionId = "s-1",
            title = "Theme",
            body = "Asks: Which color do you prefer?\n1. Red  2. Blue",
            parts = null,
        )
        assertEquals("req-1", NotificationReplySupport.matchAttentionQuestion(legacyAttention, listOf(q1))?.permission?.requestId)

        // Two waiting requests with the exact same question text and no requestId: refuse to guess.
        assertNull(NotificationReplySupport.matchAttentionQuestion(legacyAttention, listOf(q1, q1Dup)))

        // Clipped prompt with trailing ellipsis still matches its unique full question.
        val clippedAttention = HostAttention(
            kind = HostAttention.Kind.PERMISSION,
            sessionId = "s-1",
            title = "Theme",
            body = "Asks: Which color do you…",
            parts = AttentionParts.Ask("Which color do you…"),
        )
        assertEquals("req-1", NotificationReplySupport.matchAttentionQuestion(clippedAttention, listOf(q1))?.permission?.requestId)

        // Normal tool permission notice is never treated as a question attention.
        val toolPerm = HostAttention(
            kind = HostAttention.Kind.PERMISSION,
            sessionId = "s-1",
            title = "Tests",
            body = "Wants to run pnpm test",
            allowOnce = HostAttention.AllowOnce("req-p1", "allow"),
            parts = AttentionParts.Run("pnpm test"),
        )
        assertFalse(NotificationReplySupport.isQuestionAttention(toolPerm))
        assertNull(NotificationReplySupport.matchAttentionQuestion(toolPerm, listOf(q1)))
    }
}
