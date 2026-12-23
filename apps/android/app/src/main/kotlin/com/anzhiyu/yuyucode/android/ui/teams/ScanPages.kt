package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.TeamErrand
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.Reach
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepChoice
import com.anzhiyu.yuyucode.android.ui.common.StepChoices
import com.anzhiyu.yuyucode.android.ui.common.StepFact
import com.anzhiyu.yuyucode.android.ui.common.StepFacts
import com.anzhiyu.yuyucode.android.ui.common.StepPage
import com.anzhiyu.yuyucode.android.ui.common.StepRemark
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.stepBlockColor
import com.anzhiyu.yuyucode.android.ui.hosts.QrReader
import com.anzhiyu.yuyucode.android.ui.hosts.openAppSettings
import com.anzhiyu.yuyucode.android.ui.hosts.rememberCameraPermission
import com.anzhiyu.yuyucode.kit.teams.ScanResult
import com.anzhiyu.yuyucode.kit.teams.ScannedDevice
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.WaitingDevice
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the camera read, when that lets nobody in to the team it is about. */
private sealed interface Reading {
    /** Some other code. */
    data object Other : Reading

    /** The code of a device that waits in another team, which is null when this phone has no such team. */
    class Elsewhere(val device: ScannedDevice, val team: TeamView?) : Reading
}

/** Reading the code of another device of the user's own. They came from the one that sent [request], if from any. */
@Composable
internal fun ScanPages(place: ErrandPlace, request: String?) {
    val app = place.app
    val view = place.view
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()
    var reading by remember { mutableStateOf<Reading?>(null) }
    var usesDigits by rememberSaveable { mutableStateOf(false) }
    LookAfter(app, view.id, WAITING_PAUSE_MS)
    val last = reading
    when {
        last is Reading.Elsewhere && last.team != null ->
            OtherTeamPage(place, last.device, last.team, onAgain = { reading = null })
        last != null -> OtherCodePage(
            place,
            title = YuyuTeamStrings.t(
                if (last is Reading.Elsewhere) "This phone isn’t in that team" else "That’s not an approval code",
            ),
            onAgain = { reading = null },
        )
        usesDigits -> ChooseDevicePage(place, onBack = { usesDigits = false })
        else -> CameraPage(
            place,
            onRead = { text ->
                haptics.confirm()
                val device = ScannedDevice.of(text)
                when {
                    device == null -> reading = Reading.Other
                    device.team == view.id -> app.teams.begin(TeamErrand.Scanned(view.id, device))
                    else -> scope.launch { reading = Reading.Elsewhere(device, app.findTeam(device.team)?.view) }
                }
            },
            onDigits = {
                val asked = view.waiting.firstOrNull { it.request == request }
                if (asked == null) usesDigits = true else app.teams.begin(TeamErrand.LetIn(view.id, asked.request))
            },
        )
    }
}

@Composable
private fun CameraPage(place: ErrandPlace, onRead: (String) -> Unit, onDigits: () -> Unit) {
    val t = YuyuTeamStrings::t
    val context = LocalContext.current
    val mayUseCamera = rememberCameraPermission()
    var isBroken by remember { mutableStateOf(false) }
    // One reading is enough, and what comes of it takes a moment.
    var isRead by remember { mutableStateOf(false) }
    StepPage(
        reach = null,
        title = t("Scan the code on your new device"),
        lead = YuyuTeamStrings.tf("Open %@ there and request approval to show it.", place.view.title),
        primary = StepAction(t("Open Settings")) { openAppSettings(context) }.takeUnless { mayUseCamera || isBroken },
        secondary = StepAction(t("Use a security code instead"), run = onDigits),
        onBack = place.app.teams::leave,
        note = { StepNotes(place.blocker ?: place.offlineNote()) },
    ) {
        Box(
            modifier = Modifier
                .widthIn(max = 300.dp)
                .fillMaxWidth()
                .aspectRatio(1f)
                .clip(RoundedCornerShape(26.dp))
                .background(if (mayUseCamera && !isBroken) Color.Black else stepBlockColor()),
            contentAlignment = Alignment.Center,
        ) {
            if (mayUseCamera && !isBroken) {
                QrReader(
                    isPaused = isRead,
                    onRead = {
                        if (!isRead) {
                            isRead = true
                            onRead(it)
                        }
                    },
                    onBroken = { isBroken = true },
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                NoCamera(
                    t(
                        if (isBroken) {
                            "The camera can’t be used right now. You can use a security code instead."
                        } else {
                            "No camera access. You can use a security code instead."
                        },
                    ),
                )
            }
        }
    }
}

@Composable
private fun NoCamera(text: String) {
    val colors = Palette.colors
    Column(
        modifier = Modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Camera, size = 26.dp, tint = colors.ink2)
        Text(text = text, style = YuyuType.body, color = colors.ink2, textAlign = TextAlign.Center)
    }
}

/** The devices of the user's own that wait, to compare digits with one of them. */
@Composable
private fun ChooseDevicePage(place: ErrandPlace, onBack: () -> Unit) {
    val app = place.app
    val view = place.view
    val now = rememberNow()
    val own = view.devicesToApprove(now).filter { it.isMine }
    fun open(device: WaitingDevice) = app.teams.begin(TeamErrand.LetIn(view.id, device.request))
    if (own.size == 1) {
        LaunchedEffect(Unit) { open(own.single()) }
        return
    }
    StepPage(
        reach = if (own.isEmpty()) Reach.Connecting else null,
        marks = YuyuIcon.Phone to YuyuIcon.Devices,
        title = YuyuTeamStrings.t("Waiting for device approval"),
        lead = YuyuTeamStrings.tf("Open %@ there and request approval to show it.", view.title).takeIf { own.isEmpty() },
        onBack = onBack,
        secondary = notNow(app),
        note = { StepNotes(place.blocker ?: place.offlineNote()) },
    ) {
        if (own.isEmpty()) return@StepPage
        StepChoices(
            own.map { device ->
                StepChoice(
                    icon = device.kind.icon,
                    title = device.title,
                    detail = device.detail(now),
                    code = device.fingerprint.shortened(),
                    onClick = { open(device) },
                )
            },
        )
    }
}

/** What was read lets nobody in to this team. */
@Composable
private fun OtherCodePage(place: ErrandPlace, title: String, onAgain: () -> Unit) {
    StepPage(
        reach = Reach.Cut,
        marks = YuyuIcon.Phone to YuyuIcon.Scan,
        title = title,
        lead = YuyuTeamStrings.tf(
            "On the new device, open Devices & security in %@ and scan the code there.",
            place.view.title,
        ),
        primary = StepAction(YuyuTeamStrings.t("Scan again"), run = onAgain),
        onBack = place.app.teams::leave,
    )
}

@Composable
private fun OtherTeamPage(place: ErrandPlace, device: ScannedDevice, team: TeamView, onAgain: () -> Unit) {
    val app = place.app
    StepPage(
        reach = Reach.Asking,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = YuyuTeamStrings.tf("This code is for %@", team.title),
        lead = null,
        primary = StepAction(YuyuTeamStrings.tf("Switch to %@", team.title)) { app.openScanned(device) },
        secondary = StepAction(YuyuTeamStrings.t("Scan again"), settles = false, run = onAgain),
        onBack = app.teams::leave,
    )
}

/** Letting in the device whose code was read: whose it is, what it gets, and how that ended. */
@Composable
internal fun ScannedPages(place: ErrandPlace, device: ScannedDevice) {
    val app = place.app
    val view = place.view
    var result by remember(device) { mutableStateOf<ScanResult?>(null) }
    WhileShown(device) {
        while (result.isOpen) {
            result = app.teams.recognise(device)
            if (result.isOpen) delay(RETRY_PAUSE_MS)
        }
    }
    val approving = place.progressOf(TeamTask.Kind.APPROVE, device.request)
    val declining = place.progressOf(TeamTask.Kind.DECLINE, device.request)
    val asked = (result as? ScanResult.Mine)?.device ?: app.teams.letIn(device.request).device
    val trouble = (approving as? TeamProgress.Stuck)?.trouble ?: (result as? ScanResult.Stuck)?.trouble
    val again = { app.teams.begin(TeamErrand.Scan(view.id)) }
    when {
        approving is TeamProgress.Done && asked != null -> ApprovedPages(
            place,
            asked,
            text = YuyuTeamStrings.tf(
                "Your new %@ can open %@. Older content fills in over time.",
                asked.kind.inText,
                view.title,
            ),
        )
        declining is TeamProgress.Done -> NotMinePage(place)
        result is ScanResult.NotMine -> SomebodyElsesPage(place, device, (result as ScanResult.NotMine).device)
        trouble == TeamTrouble.GONE || trouble == TeamTrouble.TIMED_OUT -> StepPage(
            reach = Reach.Late,
            marks = YuyuIcon.Phone to device.kind.icon,
            title = YuyuTeamStrings.t("This code has expired"),
            lead = YuyuTeamStrings.t(
                "Scan the code the new device shows now. If there isn’t one, tap Request again there.",
            ),
            primary = StepAction(YuyuTeamStrings.t("Scan again"), run = again),
            onBack = app.teams::leave,
        )
        trouble == TeamTrouble.DIFFERENT -> OtherDevicePage(place, device.kind)
        trouble == TeamTrouble.CHECK_STARTED -> StepPage(
            reach = Reach.Cut,
            marks = YuyuIcon.Phone to device.kind.icon,
            title = YuyuTeamStrings.t("This request is already being checked with a security code"),
            lead = YuyuTeamStrings.t(
                "The approval code no longer works. Finish that check, or request again on the new device.",
            ),
            primary = StepAction(YuyuTeamStrings.t("Got it"), run = app.teams::leave),
        )
        trouble == TeamTrouble.ALREADY -> EndedPage(
            place,
            device = asked,
            title = YuyuTeamStrings.t("Approved"),
            text = null,
            reach = Reach.Done,
        )
        else -> ScannedPage(place, device, result)
    }
}

/** Whether nothing is known yet, as the server could not be asked. */
private val ScanResult?.isOpen: Boolean
    get() = this == null || this == ScanResult.Stuck(TeamTrouble.UNREACHABLE) || this == ScanResult.Stuck(TeamTrouble.SIGN_IN)

/** Has the user look at whose device this is. Until the server has said so too, there is only what the code says. */
@Composable
private fun ScannedPage(place: ErrandPlace, device: ScannedDevice, result: ScanResult?) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val view = place.view
    val owner = rememberOwnerCheck(app, place.activity)
    val approving = place.progressOf(TeamTask.Kind.APPROVE, device.request)
    val declining = place.progressOf(TeamTask.Kind.DECLINE, device.request)
    val asked = (result as? ScanResult.Mine)?.device
    val isBusy = approving is TeamProgress.Running || declining is TeamProgress.Running
    StepPage(
        reach = if (result.isOpen || isBusy) Reach.Connecting else Reach.Asking,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = YuyuTeamStrings.tf("Approve this %@?", device.kind.inText),
        lead = YuyuTeamStrings.tf("It joins %@ as you and sees the projects you can see.", view.title),
        primary = when {
            owner.lacksLock -> StepAction(t("Open Settings"), run = owner::openSettings)
            result is ScanResult.Stuck && !result.isOpen ->
                StepAction(t("Scan again")) { app.teams.begin(TeamErrand.Scan(view.id)) }
            else -> StepAction(
                label = when {
                    approving is TeamProgress.Running -> t("Approving…")
                    approving is TeamProgress.Stuck -> t("Try again")
                    else -> t("Approve")
                },
                isEnabled = place.blocker == null && declining !is TeamProgress.Running,
                isBusy = result.isOpen || approving is TeamProgress.Running,
            ) {
                owner.before(t("Confirm it’s you before approving this device")) { app.teams.approve(device) }
            }
        },
        secondary = StepAction(
            t("Not mine"),
            isEnabled = asked != null && !isBusy,
            isBusy = declining is TeamProgress.Running,
        ) { app.teams.decline(view.id, device.request) },
        onBack = app.teams::leave,
        note = {
            StepNotes(
                place.blocker
                    ?: t("Set a screen lock first").takeIf { owner.lacksLock }
                    ?: (result as? ScanResult.Stuck)?.takeUnless { it.isOpen }?.let { troubleText(it.trouble) }
                    ?: place.noteOn(approving)
                    ?: place.noteOn(declining),
            )
        },
    ) {
        if (asked == null) {
            StepFacts(listOf(StepFact(t("Kind"), device.kind.label), fingerprintFact(device.fingerprint)))
        } else {
            DeviceFacts(place, asked)
        }
        StepRemark(t("The same fingerprint is next to the code on the new device."))
    }
}

/** Digits have to be compared for the device of somebody else, by those who may let it in. */
@Composable
private fun SomebodyElsesPage(place: ErrandPlace, scanned: ScannedDevice, device: WaitingDevice?) {
    val app = place.app
    StepPage(
        reach = Reach.Cut,
        marks = YuyuIcon.Phone to scanned.kind.icon,
        title = YuyuTeamStrings.t("This isn’t your device"),
        lead = YuyuTeamStrings.t(
            "Scanning only approves your own devices. For someone else’s, check a security code.",
        ),
        primary = if (device == null) {
            StepAction(YuyuTeamStrings.t("Got it"), run = app.teams::leave)
        } else {
            StepAction(YuyuTeamStrings.t("Check a security code")) {
                app.teams.begin(TeamErrand.LetIn(place.view.id, device.request))
            }
        },
        onBack = app.teams::leave,
    )
}

/** The server now has something else under a request than what this phone saw, so the team is stopped. */
@Composable
internal fun OtherDevicePage(place: ErrandPlace, kind: TeamDeviceKind) {
    val app = place.app
    val stop = place.view.stop
    StepPage(
        reach = Reach.Cut,
        marks = YuyuIcon.Phone to kind.icon,
        title = YuyuTeamStrings.t("This device doesn’t match its request"),
        lead = YuyuTeamStrings.t(
            "Not approved, and team actions are paused. Don’t try again. Send the details to your company’s IT.",
        ),
        primary = stop?.let {
            StepAction(YuyuTeamStrings.t("Copy details"), icon = YuyuIcon.Copy, run = detailsCopier(app, place.view, it))
        },
        secondary = StepAction(YuyuStrings.t("Done"), settles = false, run = app.teams::leave),
    )
}

/** How long to leave the server alone before it is asked about a code again. */
private const val RETRY_PAUSE_MS = 4_000L
