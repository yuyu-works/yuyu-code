package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.system.KeepAliveStateMachine
import com.anzhiyu.yuyucode.android.system.KeepAliveSyncAction
import com.anzhiyu.yuyucode.android.system.LiveUpdatePhase
import com.anzhiyu.yuyucode.android.system.LiveUpdateState
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
import com.anzhiyu.yuyucode.android.system.buildLiveUpdateContent
import com.anzhiyu.yuyucode.android.ui.artifacts.sharingFailureText
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.android.ui.home.formatAbnormalTurnLine
import com.anzhiyu.yuyucode.android.ui.main.formatOfflineSeen
import com.anzhiyu.yuyucode.android.ui.marketplace.formatIsoShortDate
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionAgentFormat
import com.anzhiyu.yuyucode.android.ui.overview.localizedInboxOutcomeLabel
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopFailure
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopSessionUiState
import com.anzhiyu.yuyucode.android.ui.remotedesktop.localizedSoundFailure
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFailure
import com.anzhiyu.yuyucode.android.ui.remotedesktop.localizedNoticeMessage
import com.anzhiyu.yuyucode.android.ui.requests.OrderedPermissionOption
import com.anzhiyu.yuyucode.android.ui.requests.PermissionActionRole
import com.anzhiyu.yuyucode.android.ui.requests.distinctPermissionOptionsByLabel
import com.anzhiyu.yuyucode.android.ui.requests.localizedPermissionOptionLabel
import com.anzhiyu.yuyucode.android.ui.routines.describeScheduleProblem
import com.anzhiyu.yuyucode.android.ui.session.NoticeCauses
import com.anzhiyu.yuyucode.android.ui.session.formatRoutineBannerTime
import com.anzhiyu.yuyucode.android.ui.session.localizeTurnFailedTitle
import com.anzhiyu.yuyucode.android.ui.session.localizedHoldReason
import com.anzhiyu.yuyucode.android.ui.settings.formatReleaseNoteDate
import com.anzhiyu.yuyucode.android.ui.settings.parsePhoneReleaseNotes
import com.anzhiyu.yuyucode.android.ui.usage.shortWindowLabel
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.ScheduleField
import com.anzhiyu.yuyucode.kit.model.ScheduleProblem
import com.anzhiyu.yuyucode.kit.model.SharingFailureException
import java.io.File
import java.time.ZoneOffset
import java.util.Locale
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class AndroidI18nMappingsAndSyncTest {

    private lateinit var savedCurrentLocale: String
    private lateinit var savedJvmLocale: Locale

    @BeforeEach
    fun setUp() {
        savedCurrentLocale = YuyuStrings.currentLocale
        savedJvmLocale = Locale.getDefault()
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedCurrentLocale
        Locale.setDefault(savedJvmLocale)
    }

    // ---- A-03: Inbox resolved outcome labels ----

    @Test
    fun `A-03 translates standard inbox outcome labels and keeps custom answers verbatim`() {
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("已归档", localizedInboxOutcomeLabel("Archived"))
        assertEquals("保持了默认", localizedInboxOutcomeLabel("Kept the default"))
        assertEquals("已批准", localizedInboxOutcomeLabel("Approved"))
        assertEquals("已拒绝", localizedInboxOutcomeLabel("Declined"))
        assertEquals("已回传", localizedInboxOutcomeLabel("Replied"))
        assertEquals("Deploy to staging", localizedInboxOutcomeLabel("Deploy to staging"))

        YuyuStrings.currentLocale = "en"
        assertEquals("Archived", localizedInboxOutcomeLabel("Archived"))
        assertEquals("Kept the default", localizedInboxOutcomeLabel("Kept the default"))
    }

    // ---- A-08: Routine schedule validation errors ----

    @Test
    fun `A-08 localizes all structured schedule format problems without English leaks in Chinese`() {
        val nowMs = 1_767_225_600_000.0
        val cases = listOf(
            Schedule.Once("2026-06-01T99:99").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.Once("bad").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.Every(minutes = 30, from = Double.NaN).problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.Weekly(days = listOf(2, 2), time = "09:00").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.Unknown("custom").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.CronExpr("@bogus").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.CronExpr("0 9 * *").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.CronExpr("abc 9 * * *").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.CronExpr("10-5 9 * * *").problem(nowMs, ZoneOffset.UTC)!!,
            Schedule.CronExpr("0,,15 9 * * *").problem(nowMs, ZoneOffset.UTC)!!,
        )
        for (problem in cases) {
            val zh = describeScheduleProblem(problem, isZh = true)
            val en = describeScheduleProblem(problem, isZh = false)
            assertNotEquals(en, zh, "Chinese and English wording must differ for $problem")
            assertFalse(zh.contains("use HH:mm"), "Leaked raw English in: $zh")
            assertFalse(zh.contains("use five fields"), "Leaked raw English in: $zh")
            assertFalse(zh.contains("choose a date"), "Leaked raw English in: $zh")
            assertFalse(zh.contains("ends before it starts"), "Leaked raw English in: $zh")
            assertFalse(zh.contains("has an empty item"), "Leaked raw English in: $zh")
        }

        val fallback = ScheduleProblem(ScheduleProblem.Reason.Format("unknown detail"), ScheduleField.EXPRESSION)
        assertTrue(describeScheduleProblem(fallback, isZh = true).contains("unknown detail"))
        assertTrue(describeScheduleProblem(fallback, isZh = false).contains("unknown detail"))
    }

    // ---- A-09: What's new bundled release notes parity, ordering, and current version ----

    private fun releaseNotesAsset(): File {
        var dir = File(System.getProperty("user.dir") ?: ".").canonicalFile
        repeat(6) {
            val candidate = File(dir, "apps/android/app/src/main/assets/release-notes.json")
            if (candidate.isFile) return candidate
            dir = dir.parentFile ?: return@repeat
        }
        error("Could not locate apps/android/app/src/main/assets/release-notes.json from ${System.getProperty("user.dir")}")
    }

    private fun compareSemver(a: String, b: String): Int {
        val pa = a.split('.').map { it.toInt() }
        val pb = b.split('.').map { it.toInt() }
        for (i in 0 until minOf(pa.size, pb.size)) {
            if (pa[i] != pb[i]) return pa[i] - pb[i]
        }
        return pa.size - pb.size
    }

    @Test
    fun `A-09 bundled release notes keep English and Chinese in sync, newest first, and mark current version`() {
        val releases = parsePhoneReleaseNotes(releaseNotesAsset().readText())
        assertTrue(releases.isNotEmpty(), "Expected at least one bundled Android release note")

        val issuePattern = Regex("#\\d+")
        for (i in releases.indices) {
            val release = releases[i]
            val en = release.items(isChinese = false)
            val zh = release.items(isChinese = true)
            assertEquals(en.size, zh.size, "Release ${release.version} en/zh counts must match")
            assertTrue(en.isNotEmpty(), "Release ${release.version} must not be empty")
            for (j in en.indices) {
                assertTrue(en[j].isNotBlank() && zh[j].isNotBlank())
                assertFalse(issuePattern.containsMatchIn(en[j]), "Issue number leaked in en: ${en[j]}")
                assertFalse(issuePattern.containsMatchIn(zh[j]), "Issue number leaked in zh: ${zh[j]}")
                assertFalse(zh[j].contains("桌面图标") || zh[j].contains("品牌图标"))
                assertFalse(en[j].contains("app icons", ignoreCase = true))
                assertFalse(en[j].contains("launcher icons", ignoreCase = true))
            }
            if (i > 0) {
                val prev = releases[i - 1]
                assertTrue(
                    compareSemver(prev.version, release.version) > 0,
                    "Expected newest first: ${prev.version} must be greater than ${release.version}",
                )
                assertTrue(
                    release.date <= prev.date,
                    "Release dates must not move backward: ${prev.date} followed by ${release.date}",
                )
            }
        }

        val latest = releases.first().version
        assertEquals(1, releases.count { it.isCurrentVersion(latest) })
        assertTrue(releases.first().isCurrentVersion(latest))
        assertEquals(0, releases.count { it.isCurrentVersion("0.0.0") })

        assertEquals("12月31日", formatReleaseNoteDate("2026-12-31", isChinese = true))
        assertEquals("Dec 31", formatReleaseNoteDate("2026-12-31", isChinese = false))
        assertEquals("1月5日", formatReleaseNoteDate("2026-01-05", isChinese = true))
        assertEquals("Jan 5", formatReleaseNoteDate("2026-01-05", isChinese = false))

        assertTrue(parsePhoneReleaseNotes("not valid json").isEmpty())
        assertTrue(parsePhoneReleaseNotes("{}").isEmpty())
        val deduped = parsePhoneReleaseNotes(
            """[{"version":"0.2.18","date":"2026-12-31","en":["First"],"zh":["第一条"]},{"version":"0.2.18","date":"2026-12-30","en":["Duplicate"],"zh":["重复"]}]""",
        )
        assertEquals(1, deduped.size)
        assertEquals(listOf("First"), deduped.single().en)
    }

    // ---- A-17: System locale change detection ----

    @Test
    fun `A-17 refreshes only when language preference is system and effective language changes`() {
        val zhKey = resolveEffectiveLanguageKey("system", Locale.SIMPLIFIED_CHINESE)
        val enKey = resolveEffectiveLanguageKey("system", Locale.US)
        assertNotEquals(zhKey, enKey)

        assertTrue(shouldRefreshOnSystemLocaleChange("system", zhKey, Locale.US))
        assertTrue(shouldRefreshOnSystemLocaleChange("system", enKey, Locale.SIMPLIFIED_CHINESE))
        assertFalse(shouldRefreshOnSystemLocaleChange("system", zhKey, Locale.CHINA))
        assertFalse(shouldRefreshOnSystemLocaleChange("en", enKey, Locale.SIMPLIFIED_CHINESE))
        assertFalse(shouldRefreshOnSystemLocaleChange("zh-CN", zhKey, Locale.US))
    }

    // ---- A-19: Active locale formatting ----

    @Test
    fun `A-19 activeLocale and date formatters follow in-app language regardless of system Locale`() {
        // Simulate a Chinese device with the in-app language explicitly switched to English.
        Locale.setDefault(Locale.SIMPLIFIED_CHINESE)
        YuyuStrings.currentLocale = "en"
        assertEquals(Locale.US, YuyuStrings.activeLocale())

        val isoEn = formatIsoShortDate("2025-11-28T12:00:00Z")
        assertTrue(isoEn != null && isoEn.startsWith("Nov "), "Expected English month, got: $isoEn")

        val offlineEn = formatOfflineSeen(
            epochMs = 1_764_331_200_000L, // 2025-11-28T12:00:00Z
            nowMs = 1_767_182_400_000L, // 2025-12-31T12:00:00Z
            zoneId = ZoneOffset.UTC,
        )
        assertEquals("Nov 28, 12:00", offlineEn)

        val bannerEn = formatRoutineBannerTime(1_732_795_200_000.0) // 2024-11-28 (not today)
        assertFalse(bannerEn.contains("月"), "Expected English month on Chinese system, got: $bannerEn")

        // Simulate an English device with the in-app language explicitly switched to Chinese.
        Locale.setDefault(Locale.US)
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(Locale.SIMPLIFIED_CHINESE, YuyuStrings.activeLocale())

        val isoZh = formatIsoShortDate("2025-11-28T12:00:00Z")
        assertTrue(isoZh != null && isoZh.contains("11月") && isoZh.endsWith("日"), "Expected Chinese date, got: $isoZh")

        val offlineZh = formatOfflineSeen(
            epochMs = 1_764_331_200_000L,
            nowMs = 1_767_182_400_000L,
            zoneId = ZoneOffset.UTC,
        )
        assertEquals("11月28日 12:00", offlineZh)
    }

    // ---- A-20: Themed channels, KeepAliveStateMachine, and RemoteDesktopFailure ----

    @Test
    fun `A-20 KeepAliveStateMachine updates running notification when language changes`() {
        val sm = KeepAliveStateMachine()
        assertEquals(
            KeepAliveSyncAction.StartService(runningCount = 1, waitingCount = 0),
            sm.sync(shouldRun = true, allowStart = true, runningCount = 1, waitingCount = 0, isChinese = false),
        )
        sm.onServiceStartCommand(isStopAction = false, fallbackRunning = 1, fallbackWaiting = 0)
        sm.onPromoteResult(succeeded = true)

        assertEquals(
            KeepAliveSyncAction.NoOp,
            sm.sync(shouldRun = true, allowStart = false, runningCount = 1, waitingCount = 0, isChinese = false),
        )
        assertEquals(
            KeepAliveSyncAction.UpdateNotification(runningCount = 1, waitingCount = 0),
            sm.sync(shouldRun = true, allowStart = false, runningCount = 1, waitingCount = 0, isChinese = true),
        )
        assertEquals(
            KeepAliveSyncAction.NoOp,
            sm.sync(shouldRun = true, allowStart = false, runningCount = 1, waitingCount = 0, isChinese = true),
        )
    }

    @Test
    fun `A-20 themed notification channel copy and RemoteDesktopFailure re-localize dynamically`() {
        YuyuStrings.currentLocale = "en"
        val enAttn = YuyuNotificationManager.localizedThemedChannelCopy("kettu_attention_kettu-theme-approval-1")
        val enUpd = YuyuNotificationManager.localizedThemedChannelCopy("kettu_updates_kettu-theme-error-2")
        assertEquals("Needs your answer", enAttn?.first)
        assertEquals("Session updates", enUpd?.first)
        assertNull(YuyuNotificationManager.localizedThemedChannelCopy("other_channel"))

        YuyuStrings.currentLocale = "zh-CN"
        val zhAttn = YuyuNotificationManager.localizedThemedChannelCopy("kettu_attention_kettu-theme-approval-1")
        val zhUpd = YuyuNotificationManager.localizedThemedChannelCopy("kettu_updates_kettu-theme-error-2")
        assertNotEquals(enAttn?.first, zhAttn?.first)
        assertNotEquals(enUpd?.first, zhUpd?.first)

        val disabled = RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.HostDisabled("Studio"))
        YuyuStrings.currentLocale = "en"
        val enDisabled = disabled.message
        YuyuStrings.currentLocale = "zh-CN"
        val zhDisabled = disabled.message
        assertTrue(enDisabled.contains("Studio"))
        assertTrue(zhDisabled.contains("Studio"))
        assertNotEquals(enDisabled, zhDisabled)

        YuyuStrings.currentLocale = "en"
        val enNotice = RemoteDesktopSessionUiState()
            .withNotice("display_asleep", RemoteDesktopNoticeEffect.SHOW, "Studio")
            .noticeMessage
        YuyuStrings.currentLocale = "zh-CN"
        val zhNotice = RemoteDesktopSessionUiState()
            .withNotice("display_asleep", RemoteDesktopNoticeEffect.SHOW, "Studio")
            .noticeMessage
        assertNotEquals(enNotice, zhNotice)
    }

    @Test
    fun soundFailuresUseTheViewerLanguage() {
        YuyuStrings.currentLocale = "en"
        assertEquals("This computer can't share its sound", localizedSoundFailure(RemoteDesktopAudioFailure.UNSUPPORTED))
        assertEquals("Allow audio recording in that computer's system settings", localizedSoundFailure(RemoteDesktopAudioFailure.DENIED))
        assertEquals("The sound stopped. Tap to try again", localizedSoundFailure(RemoteDesktopAudioFailure.FAILED))
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("那台电脑还听不了声音", localizedSoundFailure(RemoteDesktopAudioFailure.UNSUPPORTED))
        assertEquals("那台电脑还没允许录制声音，在它的系统设置里打开", localizedSoundFailure(RemoteDesktopAudioFailure.DENIED))
        assertEquals("声音断了，再点一次试试", localizedSoundFailure(RemoteDesktopAudioFailure.FAILED))
    }

    // ---- S-01: Remote desktop notice codes ----

    @Test
    fun `S-01 maps display_asleep and no_active_display and hides unknown host notice copy`() {
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("正在等锁屏画面", YuyuStrings.t("Waiting for the lock screen…"))
        assertEquals(
            "显示器睡着了，点「唤醒」就能接着看。",
            localizedNoticeMessage("display_asleep", "Studio", canWake = true),
        )
        assertEquals("唤醒", YuyuStrings.t("Wake"))
        assertEquals("显示器睡着了，要等那台电脑亮屏。", localizedNoticeMessage("display_asleep", "Studio"))
        assertEquals("那台电脑暂时抓不到画面，正在自动重试。", localizedNoticeMessage("capture_failed", "Studio"))
        val denied = RemoteDesktopFailure.PermissionsMissing
        assertEquals("那台电脑没有给录屏或辅助功能权限。请在它的系统设置里，为鱼鱼 Code 打开录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖），再重试。", denied.localizedMessage())
        assertEquals(denied.localizedMessage(), localizedNoticeMessage("permission_lost", "Studio"))
        assertEquals("录屏或控制权限已被收回", YuyuStrings.t("Screen recording or control permission was revoked"))
        assertEquals(
            "那台电脑没有亮着的显示器。接上显示器或打开盖子，画面会自动出现。",
            localizedNoticeMessage("no_active_display", "Studio"),
        )
        val zhUnknown = localizedNoticeMessage("future_code", "Studio")
        assertTrue(zhUnknown.isNotBlank())
        assertFalse(zhUnknown.contains("future_code"))
        assertFalse(zhUnknown.contains("Studio"))

        YuyuStrings.currentLocale = "en"
        assertEquals(
            "The display is asleep. Tap Wake to continue.",
            localizedNoticeMessage("display_asleep", "Studio", canWake = true),
        )
        assertEquals("The display is asleep. The picture returns when it wakes.", localizedNoticeMessage("display_asleep", "Studio"))
        assertEquals("That computer can’t capture its screen right now. Retrying automatically.", localizedNoticeMessage("capture_failed", "Studio"))
        assertEquals(
            "That computer hasn’t allowed Screen Recording or Accessibility. In its System Settings, allow Yuyu Code under Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then retry.",
            denied.localizedMessage(),
        )
        assertEquals(denied.localizedMessage(), localizedNoticeMessage("permission_lost", "Studio"))
        assertEquals(
            "No display is on at that computer. Connect one or open the lid, and the picture will appear.",
            localizedNoticeMessage("no_active_display", "Studio"),
        )
        val enUnknown = localizedNoticeMessage("future_code", "Studio")
        assertEquals(
            "The computer sent a notice this version of the app doesn't know yet. Update the app to see it.",
            enUnknown,
        )
        assertNotEquals(enUnknown, zhUnknown)
    }

    // ---- S-02: Session turn_failed title ----

    @Test
    fun `S-02 re-localizes generic turn failed titles and leaves specific or non-error notices intact`() {
        val englishTurnFailed = NoticeEntry(
            id = "n1",
            severity = NoticeEntry.Severity.ERROR,
            title = "The turn failed",
            cause = NoticeCauses.TURN_FAILED,
        )
        val chineseTurnFailed = NoticeEntry(
            id = "n2",
            severity = NoticeEntry.Severity.ERROR,
            title = "本轮对话失败",
            cause = null,
        )
        val providerFailure = NoticeEntry(
            id = "n3",
            severity = NoticeEntry.Severity.ERROR,
            title = "OpenAI is out of balance",
            cause = NoticeCauses.TURN_FAILED,
        )
        val infoNotice = NoticeEntry(
            id = "n4",
            severity = NoticeEntry.Severity.INFO,
            title = "The turn failed",
            cause = null,
        )
        val agentStopped = NoticeEntry(
            id = "n5",
            severity = NoticeEntry.Severity.ERROR,
            title = "The turn failed",
            cause = NoticeCauses.AGENT_STOPPED,
        )

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("本轮对话失败", localizeTurnFailedTitle(englishTurnFailed))
        assertEquals("本轮对话失败", localizeTurnFailedTitle(chineseTurnFailed))
        assertEquals("OpenAI is out of balance", localizeTurnFailedTitle(providerFailure))
        assertEquals("The turn failed", localizeTurnFailedTitle(infoNotice))
        assertEquals("The turn failed", localizeTurnFailedTitle(agentStopped))

        YuyuStrings.currentLocale = "en"
        assertEquals("The turn failed", localizeTurnFailedTitle(chineseTurnFailed))
        assertEquals("The turn failed", localizeTurnFailedTitle(englishTurnFailed))
    }

    // ---- S-05: Fixed permission option IDs ----

    @Test
    fun `S-05 maps fixed Codex and Claude option IDs and keeps decline distinct from cancel`() {
        val allowSession = PendingPermission.Option("allow_for_session", "Allow for this session", PermissionKind.ALLOW_ALWAYS)
        val allowPermTurn = PendingPermission.Option("allow_permissions_turn", "Allow for this turn", PermissionKind.ALLOW_ONCE)
        val allowPermSession = PendingPermission.Option("allow_permissions_session", "Allow for this session", PermissionKind.ALLOW_ALWAYS)
        val allowEdit = PendingPermission.Option("allow_once", "Allow this edit", PermissionKind.ALLOW_ONCE)
        val decline = PendingPermission.Option("decline", "Deny, and keep going", PermissionKind.REJECT_ONCE)
        val cancel = PendingPermission.Option("cancel", "Deny, and say what to do instead", PermissionKind.REJECT_ONCE)
        val exitAuto = PendingPermission.Option("exit-plan-auto", "Auto", PermissionKind.ALLOW_ALWAYS)
        val exitAcceptEdits = PendingPermission.Option("exit-plan-accept-edits", "Accept edits", PermissionKind.ALLOW_ALWAYS)
        val exitDefault = PendingPermission.Option("exit-plan-default", "Ask before edits", PermissionKind.ALLOW_ONCE)
        val keepPlanning = PendingPermission.Option("reject", "Keep planning", PermissionKind.REJECT_ONCE, note = true)
        val dynamicRule = PendingPermission.Option("allow-with-updates", "Always allow `git status` in this project", PermissionKind.ALLOW_ALWAYS)

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("本次会话允许", localizedPermissionOptionLabel(allowSession))
        assertEquals("这一轮内都允许", localizedPermissionOptionLabel(allowPermTurn))
        assertEquals("本次会话允许", localizedPermissionOptionLabel(allowPermSession))
        assertEquals("允许这次修改", localizedPermissionOptionLabel(allowEdit))
        assertEquals("拒绝，并继续", localizedPermissionOptionLabel(decline))
        assertEquals("拒绝，并说明该怎么做", localizedPermissionOptionLabel(cancel))
        assertEquals("自动", localizedPermissionOptionLabel(exitAuto))
        assertEquals("接受编辑", localizedPermissionOptionLabel(exitAcceptEdits))
        assertEquals("编辑前询问", localizedPermissionOptionLabel(exitDefault))
        assertEquals("继续规划", localizedPermissionOptionLabel(keepPlanning))
        assertEquals("Always allow `git status` in this project", localizedPermissionOptionLabel(dynamicRule))

        val distinct = distinctPermissionOptionsByLabel(
            listOf(
                OrderedPermissionOption(decline, PermissionActionRole.Destructive),
                OrderedPermissionOption(cancel, PermissionActionRole.Destructive),
            ),
        )
        assertEquals(2, distinct.size)

        YuyuStrings.currentLocale = "en"
        assertEquals("Keep planning", localizedPermissionOptionLabel(keepPlanning.copy(name = "继续规划")))
        assertEquals("Allow this edit", localizedPermissionOptionLabel(allowEdit.copy(name = "允许这次修改")))
    }

    @Test
    fun `S-05 distinguishes reject Deny, keep planning, long deny, and unrecognized names`() {
        val plainDeny = PendingPermission.Option("reject", "Deny", PermissionKind.REJECT_ONCE)
        val chineseDeny = PendingPermission.Option("reject", "拒绝", PermissionKind.REJECT_ONCE)
        val declineDeny = PendingPermission.Option("reject", "Decline", PermissionKind.REJECT_ONCE)
        val keepPlanning = PendingPermission.Option("reject", "Keep planning", PermissionKind.REJECT_ONCE, note = true)
        val longDeny = PendingPermission.Option("reject", "Deny, and say what to do instead", PermissionKind.REJECT_ONCE)
        val longDenyZh = PendingPermission.Option("reject", "拒绝，并说明该怎么做", PermissionKind.REJECT_ONCE)
        val customReject = PendingPermission.Option("reject", "Skip this step", PermissionKind.REJECT_ONCE)

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("拒绝", localizedPermissionOptionLabel(plainDeny))
        assertEquals("拒绝", localizedPermissionOptionLabel(chineseDeny))
        assertEquals("拒绝", localizedPermissionOptionLabel(declineDeny))
        assertEquals("继续规划", localizedPermissionOptionLabel(keepPlanning))
        assertEquals("拒绝，并说明该怎么做", localizedPermissionOptionLabel(longDeny))
        assertEquals("拒绝，并说明该怎么做", localizedPermissionOptionLabel(longDenyZh))
        assertEquals("Skip this step", localizedPermissionOptionLabel(customReject))

        YuyuStrings.currentLocale = "en"
        assertEquals("Deny", localizedPermissionOptionLabel(plainDeny))
        assertEquals("Deny", localizedPermissionOptionLabel(chineseDeny))
        assertEquals("Deny", localizedPermissionOptionLabel(declineDeny))
        assertEquals("Keep planning", localizedPermissionOptionLabel(keepPlanning))
        assertEquals("Deny, and say what to do instead", localizedPermissionOptionLabel(longDeny))
        assertEquals("Deny, and say what to do instead", localizedPermissionOptionLabel(longDenyZh))
        assertEquals("Skip this step", localizedPermissionOptionLabel(customReject))
    }

    // ---- S-09: Plan limit window labels ----

    @Test
    fun `S-09 localizes known and scoped plan limit labels while preserving unknown labels`() {
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("5 小时", localizedPlanLimitLabel(PlanLimit(window = "five_hour", label = "5-hour")))
        assertEquals("每周", localizedPlanLimitLabel(PlanLimit(window = "seven_day", label = "Weekly")))
        assertEquals("会话", localizedPlanLimitLabel(PlanLimit(window = "session", label = "Session")))
        assertEquals("额外用量", localizedPlanLimitLabel(PlanLimit(window = "overage", label = "Extra usage")))
        assertEquals(
            "每周 · Sonnet",
            localizedPlanLimitLabel(PlanLimit(window = "seven_day_sonnet", label = "Weekly · Sonnet")),
        )
        assertEquals(
            "每周 · GPT-5.3-Codex-Spark",
            localizedPlanLimitLabel(PlanLimit(window = "spark_seven_day", label = "Weekly · GPT-5.3-Codex-Spark")),
        )
        assertEquals("5 小时", localizedPlanLimitLabel(PlanLimit(window = "five_hour", label = "")))
        assertEquals("Custom quota", localizedPlanLimitLabel(PlanLimit(window = "custom", label = "Custom quota")))

        YuyuStrings.currentLocale = "en"
        assertEquals("Weekly · Sonnet", localizedPlanLimitLabel("Weekly · Sonnet"))
        assertEquals("Extra usage", localizedPlanLimitLabel("Extra usage"))
    }

    @Test
    fun `S-09 localizes plan limit labels in usageWarningTag, formatAbnormalTurnLine, UsageScreen, and LiveUpdates`() {
        YuyuStrings.currentLocale = "zh-CN"

        val agent5h = AgentStatus(
            id = "claude-code",
            name = "Claude Code",
            state = "ready",
            limits = listOf(PlanLimit(window = "five_hour", label = "5-hour", usedPercent = 85.0)),
        )
        assertEquals("5 小时 85%" to false, NewSessionAgentFormat.usageWarningTag(agent5h))

        val agentWeekly = AgentStatus(
            id = "codex",
            name = "Codex",
            state = "ready",
            limits = listOf(PlanLimit(window = "seven_day", label = "Weekly", usedPercent = 96.0)),
        )
        assertEquals("每周 96%" to true, NewSessionAgentFormat.usageWarningTag(agentWeekly))

        val nowMs = 1_767_225_600_000L
        val abnormal5h = formatAbnormalTurnLine(
            lastTurn = LastTurn(
                reason = LastTurn.Reason.LIMIT,
                endedAt = nowMs.toDouble(),
                limit = LastTurn.Limit(window = "five_hour", label = "5-hour", account = "claude"),
            ),
            nowMs = nowMs,
            zoneId = ZoneOffset.UTC,
        )
        assertTrue(abnormal5h != null && abnormal5h.second)
        assertTrue(abnormal5h!!.first.contains("5 小时"), "Expected Chinese 5-hour label, got: ${abnormal5h.first}")
        assertFalse(abnormal5h.first.contains("5-hour"), "Leaked raw English label: ${abnormal5h.first}")

        val abnormalWeekly = formatAbnormalTurnLine(
            lastTurn = LastTurn(
                reason = LastTurn.Reason.LIMIT,
                endedAt = nowMs.toDouble(),
                limit = LastTurn.Limit(
                    window = "seven_day",
                    label = "Weekly",
                    account = "codex",
                    resetsAt = (nowMs + 3_600_000L).toDouble(),
                ),
            ),
            nowMs = nowMs,
            zoneId = ZoneOffset.UTC,
        )
        assertTrue(abnormalWeekly != null && abnormalWeekly.second)
        assertTrue(abnormalWeekly!!.first.contains("每周"), "Expected Chinese Weekly label, got: ${abnormalWeekly.first}")
        assertFalse(abnormalWeekly.first.contains("Weekly"), "Leaked raw English label: ${abnormalWeekly.first}")

        assertEquals(
            "每周",
            shortWindowLabel(PlanLimit(window = "custom_weekly", label = "Weekly · Sonnet"), isZh = true),
        )

        val live5h = buildLiveUpdateContent(
            state = LiveUpdateState(
                phase = LiveUpdatePhase.ERROR,
                leadTitle = "Build",
                leadHostName = "Mac",
                limitLabel = "5-hour",
                limitResetsAtMs = nowMs + 600_000L,
            ),
            nowMs = nowMs,
        )
        assertTrue(live5h.body.contains("5 小时"), "Expected Chinese 5-hour label in LiveUpdate, got: ${live5h.body}")
        assertFalse(live5h.body.contains("5-hour"), "Leaked raw English label in LiveUpdate: ${live5h.body}")

        val liveWeekly = buildLiveUpdateContent(
            state = LiveUpdateState(
                phase = LiveUpdatePhase.ERROR,
                leadTitle = "Build",
                leadHostName = "Mac",
                limitLabel = "Weekly",
            ),
            nowMs = nowMs,
        )
        assertTrue(liveWeekly.body.contains("每周"), "Expected Chinese Weekly label in LiveUpdate, got: ${liveWeekly.body}")
        assertFalse(liveWeekly.body.contains("Weekly"), "Leaked raw English label in LiveUpdate: ${liveWeekly.body}")
    }

    // ---- S-10: Marketplace holdReason codes ----

    @Test
    fun `S-10 maps all 5 Marketplace holdReason codes and keeps unknown codes verbatim`() {
        val codes = listOf("native_review", "script_review", "permission_review", "scan_error", "scan_review")
        for (code in codes) {
            YuyuStrings.currentLocale = "en"
            val en = localizedHoldReason(code)
            YuyuStrings.currentLocale = "zh-CN"
            val zh = localizedHoldReason(code)
            assertNotEquals(code, en, "Expected localized English text for $code")
            assertNotEquals(code, zh, "Expected localized Chinese text for $code")
            assertNotEquals(en, zh, "Expected distinct EN and ZH text for $code")
        }
        assertEquals("future_hold_code", localizedHoldReason("future_hold_code"))
    }

    // ---- S-11: All 17 Page Sharing failure codes ----

    @Test
    fun `S-11 maps all 17 sharing failure codes in Chinese and English with unknown fallback`() {
        val all17 = listOf(
            "network",
            "signed_out",
            "other_account",
            "storage_full",
            "page_too_large",
            "taken_down",
            "sharing_suspended",
            "sharing_disabled",
            "unsupported_file",
            "rate_limited",
            "not_found",
            "invalid_token",
            "no_subdomain",
            "worker_limit",
            "no_account",
            "encryption",
            "unavailable",
        )
        for (code in all17) {
            val err = SharingFailureException(reason = code, detailMessage = "raw server english")
            YuyuStrings.currentLocale = "zh-CN"
            val zh = sharingFailureText(err)
            assertNotEquals("raw server english", zh, "Code $code fell back to raw English in ZH")
            assertNotEquals(code, zh, "Code $code fell back to raw code in ZH")

            YuyuStrings.currentLocale = "en"
            val en = sharingFailureText(err)
            assertNotEquals("raw server english", en, "Code $code fell back to raw server message in EN")
            assertFalse(en.contains("Kettu"), "Brand leak in EN sharing text for $code: $en")
        }

        val unknownWithDetail = SharingFailureException(reason = "future_reason", detailMessage = "Custom server text")
        assertEquals("Custom server text", sharingFailureText(unknownWithDetail))
        val unknownNoDetail = SharingFailureException(reason = "future_reason", detailMessage = null)
        assertEquals("future_reason", sharingFailureText(unknownNoDetail))
    }
}
