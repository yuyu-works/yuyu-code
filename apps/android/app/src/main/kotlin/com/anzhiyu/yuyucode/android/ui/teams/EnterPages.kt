package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.TeamErrand
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.FadesIn
import com.anzhiyu.yuyucode.android.ui.common.InStepRoom
import com.anzhiyu.yuyucode.android.ui.common.Reach
import com.anzhiyu.yuyucode.android.ui.common.SaysChanges
import com.anzhiyu.yuyucode.android.ui.common.ScreenStaysOn
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepChoice
import com.anzhiyu.yuyucode.android.ui.common.StepChoices
import com.anzhiyu.yuyucode.android.ui.common.StepDialog
import com.anzhiyu.yuyucode.android.ui.common.StepDisclosure
import com.anzhiyu.yuyucode.android.ui.common.StepFact
import com.anzhiyu.yuyucode.android.ui.common.StepFacts
import com.anzhiyu.yuyucode.android.ui.common.StepPage
import com.anzhiyu.yuyucode.android.ui.common.StepRemark
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.hosts.generateQrBitmap
import com.anzhiyu.yuyucode.kit.teams.DeviceCheck
import com.anzhiyu.yuyucode.kit.teams.EndedRequest
import com.anzhiyu.yuyucode.kit.teams.JoinedBy
import com.anzhiyu.yuyucode.kit.teams.RequestEnd
import com.anzhiyu.yuyucode.kit.teams.RequestStage
import com.anzhiyu.yuyucode.kit.teams.RequestView
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamFacts
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamRole
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Getting this phone let in: from asking, over whatever the user has to do for it here, to being in. */
@Composable
internal fun EnterPages(place: ErrandPlace) {
    val app = place.app
    val view = place.view
    val asking = place.progressOf(TeamTask.Kind.ASK)
    // What is there of an earlier request stays until the new one is out.
    val isAsking = asking is TeamProgress.Running
    val request = view.request.takeUnless { isAsking }
    val last = view.lastRequest
    when {
        view.standing == TeamStanding.APPROVED -> InPage(place)
        // The home says that all has to wait.
        view.stop != null -> LaunchedEffect(Unit) { app.teams.leave() }
        request != null -> RequestPages(place, request)
        isAsking -> WaitingPages(place, request = null)
        asking is TeamProgress.Stuck -> AskTroublePage(place, asking.trouble)
        // The home says how it ended.
        view.ending != null -> LaunchedEffect(Unit) { app.teams.leave() }
        last != null -> LastRequestPage(place, last)
        else -> LaunchedEffect(Unit) { app.teams.leave() }
    }
}

@Composable
private fun RequestPages(place: ErrandPlace, request: RequestView) {
    val pauseMs = when (request.stage) {
        RequestStage.SENDING, RequestStage.WAITING, RequestStage.READY -> WAITING_PAUSE_MS
        RequestStage.CHOSEN, RequestStage.COMPARING, RequestStage.MATCHED -> COMPARING_PAUSE_MS
        RequestStage.CONFIRMING, RequestStage.TIMED_OUT -> null
    }
    // The directory retries a restore even while this page is open.
    if (pauseMs != null && !place.view.isRestoring) LookAfterRequest(place.app, place.view.id, pauseMs)
    when (request.stage) {
        RequestStage.SENDING, RequestStage.WAITING -> WaitingPages(place, request)
        RequestStage.READY, RequestStage.CHOSEN -> CheckPages(place, request)
        RequestStage.COMPARING, RequestStage.MATCHED -> DigitsPage(place, request, request.checks.first())
        RequestStage.CONFIRMING -> ConfirmTeamPage(place, request)
        RequestStage.TIMED_OUT -> EndPage(
            place,
            reach = Reach.Late,
            title = YuyuTeamStrings.t("This check timed out"),
            text = YuyuTeamStrings.t("The code works for 10 minutes. Agree on a time, then request again."),
        )
    }
}

/** Another device has to do something first, which one depends on what the user has. */
@Composable
private fun WaitingPages(place: ErrandPlace, request: RequestView?) {
    val view = place.view
    var usesDigits by rememberSaveable(request?.id) { mutableStateOf(false) }
    val own = view.otherDevices
    val hasPhone = own.any { it.kind == TeamDeviceKind.PHONE }
    val canBeScanned = request?.canBeScanned ?: !view.goesByDigits
    when {
        own.isEmpty() && view.isOwnedByMe -> RecoveryCodePage(place)
        // Nobody else lets in somebody who has a device already, even if it is of no use.
        own.isEmpty() && view.devices.any { it.isLost } ->
            LaunchedEffect(Unit) { place.app.teams.begin(TeamErrand.WithoutDevices(view.id)) }
        own.isEmpty() -> WaitForSomebodyPage(place, request)
        hasPhone && canBeScanned && !usesDigits ->
            CodePage(place, request, onDigits = { usesDigits = true })
        else -> StartElsewherePage(place, request, hasComputer = own.any { it.kind == TeamDeviceKind.COMPUTER })
    }
}

/** This phone is in. The team takes the place of this page without a word about it. */
@Composable
private fun InPage(place: ErrandPlace) {
    val context = LocalContext.current
    LaunchedEffect(Unit) {
        if (isSystemAnimationEnabled(context)) delay(IN_MS)
        place.app.teams.leave()
    }
    StepPage(
        reach = Reach.Done,
        title = place.view.title,
        lead = null,
        marks = YuyuIcon.Phone to YuyuIcon.Users,
    )
}

/** Shows the code that lets this phone in, for a phone that is in already. */
@Composable
private fun CodePage(place: ErrandPlace, request: RequestView?, onDigits: () -> Unit) {
    val t = YuyuTeamStrings::t
    val now = rememberNow()
    val untilMs = request?.expiresAtMs
    ScreenStaysOn(bright = true)
    StepPage(
        reach = Reach.Connecting,
        marks = YuyuIcon.Phone to YuyuIcon.Phone,
        title = t("Scan this with your other phone"),
        lead = YuyuTeamStrings.tf("On that phone, open %@ and tap Scan at the top.", place.view.title),
        secondary = StepAction(t("Use a security code instead"), isEnabled = request != null, run = onDigits),
        plain = notNow(place.app),
        note = {
            StepNotes(
                place.waitingNote(request),
                timeLeft = if (untilMs == null || minutesLeft(untilMs, now) > FRESH_MINUTES) {
                    t("Good for 48 hours. You can leave this page.")
                } else {
                    timeLeft(untilMs, now)
                },
            )
        },
    ) {
        var below by remember { mutableIntStateOf(0) }
        InStepRoom { room ->
            ApprovalCode(
                code = place.codes?.scan.takeIf { request != null },
                side = codeSide(room, with(LocalDensity.current) { below.toDp() }),
            )
        }
        Box(Modifier.onSizeChanged { below = it.height }) { OwnFingerprint(request) }
    }
}

/**
 * The other phone can only read the code when all of it is seen. What is [below] is seen as well where that
 * leaves the code large enough to be read with ease.
 */
private fun codeSide(room: Dp?, below: Dp): Dp = when {
    room == null -> LARGEST_CODE
    room - below >= EASY_CODE -> minOf(room - below, LARGEST_CODE)
    else -> room.coerceIn(SMALLEST_CODE, LARGEST_CODE)
}

/** A code on white in every theme, or room for the one that is still to come. */
@Composable
private fun ApprovalCode(code: String?, side: Dp) {
    val image by produceState<ImageBitmap?>(null, code) {
        value = code?.let { withContext(Dispatchers.Default) { generateQrBitmap(it, CODE_PIXELS) } }
    }
    val said = YuyuTeamStrings.t("Approval code. Scan it with another device.")
    val shape = RoundedCornerShape(26.dp)
    Box(
        modifier = Modifier
            .widthIn(max = side)
            .fillMaxWidth()
            .aspectRatio(1f)
            .clip(shape)
            .background(if (image == null) Palette.colors.subtle else Color.White)
            .border(0.5.dp, Palette.colors.line, shape)
            .padding(12.dp),
        contentAlignment = Alignment.Center,
    ) {
        image?.let {
            FadesIn {
                Image(
                    bitmap = it,
                    contentDescription = said,
                    filterQuality = FilterQuality.None,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }
}

/** What this phone's request looks like on the other device, to compare the two. */
@Composable
private fun OwnFingerprint(request: RequestView?) {
    if (request == null) return
    val colors = Palette.colors
    val label = YuyuTeamStrings.t("This phone’s fingerprint")
    val spoken = "$label, ${request.fingerprint.spokenFingerprint}"
    Column(
        modifier = Modifier
            .padding(top = 18.dp)
            .semantics(mergeDescendants = true) { contentDescription = spoken },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(text = label, style = YuyuType.facts, color = colors.ink3)
        Text(
            text = request.fingerprint.inLines,
            style = YuyuType.mono.copy(fontSize = 14.sp, lineHeight = 23.sp),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun RetryNote(request: RequestView?) {
    if (request?.followsDecline == true) {
        StepRemark(YuyuStrings.t("Your last request was declined. Check the digits this time."))
    }
}

/** The user has to begin on a device of their own that is in, where this phone cannot be scanned. */
@Composable
private fun StartElsewherePage(place: ErrandPlace, request: RequestView?, hasComputer: Boolean) {
    val t = YuyuTeamStrings::t
    val now = rememberNow()
    ScreenStaysOn()
    StepPage(
        reach = Reach.Connecting,
        marks = YuyuIcon.Phone to if (hasComputer) YuyuIcon.Computer else YuyuIcon.Phone,
        title = t(if (hasComputer) "Start the check on your computer" else "Start the check on your other phone"),
        lead = YuyuTeamStrings.tf(
            if (hasComputer) {
                "Open Members & approvals in %@, find this phone and choose Start security check."
            } else {
                "On that phone, open %@, tap Scan at the top, then Use a security code instead."
            },
            place.view.title,
        ),
        secondary = notNow(place.app),
        plain = StepAction(t("Don’t have any of them?")) { place.app.teams.begin(TeamErrand.WithoutDevices(place.view.id)) },
        note = { StepNotes(place.waitingNote(request), timeLeft = request?.expiresAtMs?.let { timeLeft(it, now) }) },
    ) {
        RetryNote(request)
        WaitingLine(YuyuTeamStrings.tf("Waiting for %@…", t(if (hasComputer) "your computer" else "your other phone")))
        OwnFingerprint(request)
    }
}

/** Somebody else has to let this phone in, and does not know of it yet. */
@Composable
private fun WaitForSomebodyPage(place: ErrandPlace, request: RequestView?) {
    val t = YuyuTeamStrings::t
    val view = place.view
    val now = rememberNow()
    val who = view.invitedBy ?: t("the team owner or an admin")
    val left = request?.expiresAtMs?.let { timeLeft(it, now) }
    val reminding = rememberReminding(
        place.app,
        request?.id,
        YuyuTeamStrings.tf(
            "I’ve asked to join %@. Please approve my phone in Yuyu Code, under Members & approvals.",
            view.title,
        ),
    )
    StepPage(
        reach = Reach.Connecting,
        marks = YuyuIcon.Phone to YuyuIcon.Phone,
        title = YuyuTeamStrings.tf("Waiting for %@ to approve this phone", who),
        lead = if (request?.isByLink == true) {
            YuyuTeamStrings.tf(
                "%@ only needs to tap once. There’s no code to check. You can leave, and this page updates when it’s done.",
                who.asStart,
            )
        } else {
            t("You’ll check 3 groups of digits together, on a call or in person. Agree on a time first.")
        },
        primary = StepAction(
            label = view.invitedBy?.let { YuyuTeamStrings.tf("Remind %@", it) } ?: t("Send a reminder"),
            icon = YuyuIcon.Share,
            isEnabled = request != null,
            below = reminding.lastTime(now),
            run = reminding.open,
        ),
        secondary = notNow(place.app),
        note = { StepNotes(place.waitingNote(request), timeLeft = left) },
    ) {
        RetryNote(request)
        StepFacts(
            listOfNotNull(
                StepFact(t("Team"), view.title),
                StepFact(t("Server"), place.server.nameForTeams),
                view.joinedBy?.takeUnless { request?.followsDecline == true }?.let { StepFact(t("Joined with"), it.label) },
            ),
        )
    }
}

internal val JoinedBy.label: String
    get() = YuyuTeamStrings.t(
        when (this) {
            JoinedBy.WEB_LINK -> "Web link"
            JoinedBy.OPEN_INVITE -> "Open invite"
            JoinedBy.APP_LINK -> "Invite link in the app"
        },
    )

/** Somebody is there to compare digits with. Whoever it is has to be settled before there are any. */
@Composable
private fun CheckPages(place: ErrandPlace, request: RequestView) {
    var chosen by rememberSaveable(request.id) { mutableStateOf<String?>(null) }
    val check = request.checks.singleOrNull() ?: request.checks.firstOrNull { it.device == chosen }
    if (check == null) {
        ChooseCheckPage(place, request.checks) { chosen = it.device }
    } else {
        // What was read about one device is no answer about another.
        key(check.device) {
            CheckPage(place, request, check, onBack = { chosen = null }.takeIf { request.checks.size > 1 })
        }
    }
}

@Composable
private fun ChooseCheckPage(place: ErrandPlace, checks: List<DeviceCheck>, onChoose: (DeviceCheck) -> Unit) {
    StepPage(
        reach = Reach.Asking,
        marks = YuyuIcon.Phone to YuyuIcon.Devices,
        title = YuyuTeamStrings.t("Choose who you’re checking with"),
        lead = null,
        secondary = notNow(place.app),
        note = { StepNotes(place.blocker ?: place.offlineNote()) },
    ) {
        StepChoices(
            checks.map { check ->
                StepChoice(
                    icon = check.kind.icon,
                    title = check.who.asStart,
                    detail = check.kind.label,
                    code = check.fingerprint.shortened(),
                    onClick = { onChoose(check) },
                )
            },
        )
    }
}

/** Has the user make sure who is on the other side, since nobody else counts once the digits show. */
@Composable
private fun CheckPage(place: ErrandPlace, request: RequestView, check: DeviceCheck, onBack: (() -> Unit)?) {
    val t = YuyuTeamStrings::t
    val now = rememberNow()
    val isChosen = request.stage == RequestStage.CHOSEN
    StepPage(
        reach = Reach.Connecting,
        marks = YuyuIcon.Phone to check.kind.icon,
        title = if (check.isMine) {
            YuyuTeamStrings.tf("Check with %@", check.who)
        } else {
            YuyuTeamStrings.tf("%@ is ready to check", check.who.asStart)
        },
        lead = if (check.isMine) {
            t("Make sure it’s the one in front of you. Once the code shows, you can’t switch to another device.")
        } else {
            YuyuTeamStrings.tf(
                "Call or meet first and make sure it’s %@. Once the code shows, you can’t switch to someone else.",
                check.who,
            )
        },
        primary = StepAction(t("Show 3-group security code"), isBusy = isChosen) {
            place.app.teams.showDigits(place.view.id, check.device)
        },
        secondary = notNow(place.app),
        onBack = onBack.takeUnless { isChosen },
        note = { StepNotes(place.blocker ?: place.offlineNote(), timeLeft = timeLeft(check.endsAtMs(now), now)) },
    ) {
        StepFacts(
            listOfNotNull(
                StepFact(t("Team"), place.view.title),
                StepFact(t("Checking with"), check.whoAndRole).takeUnless { check.isMine },
                StepFact(t(if (check.isMine) "Kind" else "Their device"), check.kind.label),
                fingerprintFact(check.fingerprint),
            ),
        )
    }
}

/** The digits of this phone, with both answers to them from the start. */
@Composable
private fun DigitsPage(place: ErrandPlace, request: RequestView, check: DeviceCheck) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val now = rememberNow(COMPARING_CLOCK_MS)
    val isMatched = request.stage == RequestStage.MATCHED
    val isLate = minutesLeft(check.endsAtMs(now), now) == 0L
    val texts = digitsTexts(check)
    ScreenStaysOn()
    SaysTimeLeft(check.endsAtMs(now), now)
    SaysChanges(texts.movesOn.takeIf { isMatched } ?: texts.isLate.takeIf { isLate })
    StepPage(
        reach = Reach.Connecting,
        marks = YuyuIcon.Phone to check.kind.icon,
        title = texts.title,
        lead = texts.lead,
        primary = if (isMatched) {
            StepAction(YuyuTeamStrings.tf("Waiting for %@ to approve…", check.who), isEnabled = false) {}
        } else {
            StepAction(t("They match")) { app.teams.answer(place.view.id, isSame = true) }
        },
        secondary = StepAction(t("They don’t match")) { app.teams.answer(place.view.id, isSame = false) },
        onBack = app.teams::leave,
        note = { StepNotes(place.blocker ?: place.offlineNote()) },
    ) {
        InStepRoom { room -> DigitRows(place.codes?.digits, room) }
        when {
            isMatched -> StepRemark(texts.movesOn.withTimeLeft(check.endsAtMs(now), now))
            // It may well be approved by now, which the user has to hear from the other side.
            isLate -> StepRemark(texts.isLate)
            else -> WaitingLine(
                YuyuTeamStrings.tf("Waiting for %@… %@ min left", check.who, minutesLeft(check.endsAtMs(now), now)),
            )
        }
    }
}

/** What to do with the digits, which are read out to somebody else, or typed in on a device that is at hand. */
private class DigitsTexts(val title: String, val lead: String, val movesOn: String, val isLate: String)

private fun digitsTexts(check: DeviceCheck): DigitsTexts {
    val t = YuyuTeamStrings::t
    return when {
        !check.isMine -> DigitsTexts(
            title = YuyuTeamStrings.tf("Read these 3 groups to %@", check.who),
            lead = YuyuTeamStrings.tf(
                "Read them on a call or in person. Don’t send a screenshot. Once %@ says they all match, tap “They match”.",
                check.who,
            ),
            movesOn = YuyuTeamStrings.tf("This page moves on once %@ approves.", check.who),
            isLate = YuyuTeamStrings.tf("It’s been a while. Check with %@ before you tap.", check.who),
        )
        check.kind == TeamDeviceKind.PHONE -> DigitsTexts(
            title = t("Enter these 3 groups on your other phone"),
            lead = t("Enter them in order. When that phone says it’s approved, come back and tap “They match”."),
            movesOn = t("This page moves on once it’s approved on that phone."),
            isLate = t("It’s been a while. Check that your other phone says it’s approved before you tap."),
        )
        else -> DigitsTexts(
            title = t("Enter these 3 groups on your computer"),
            lead = t("Enter them in order. When your computer says it’s approved, come back and tap “They match”."),
            movesOn = t("This page moves on once it’s approved there."),
            isLate = t("It’s been a while. Check that your computer says it’s approved before you tap."),
        )
    }
}

/** Says whose team this is once it is known for sure. Nothing of it is opened before the user agrees. */
@Composable
private fun ConfirmTeamPage(place: ErrandPlace, request: RequestView) {
    val t = YuyuTeamStrings::t
    val view = place.view
    val facts = request.facts ?: return
    var isLeaving by remember { mutableStateOf(false) }
    var isConfirmed by remember(facts) { mutableStateOf(false) }
    fun nameOf(account: String?) = personName(view.members.firstOrNull { it.account == account }?.name, place.server.isOfficial)
    StepPage(
        reach = Reach.Done,
        marks = YuyuIcon.Phone to YuyuIcon.Users,
        title = t("Confirm this team"),
        lead = t(
            if (view.joinedBy == JoinedBy.WEB_LINK || view.joinedBy == JoinedBy.OPEN_INVITE) {
                "You joined with a web link, so these couldn’t be checked at first. Now they have been. Take a look."
            } else {
                "These couldn’t be checked before the approval. Now they have been. Take a look."
            },
        ),
        primary = StepAction(t("Confirm and keep access"), isBusy = isConfirmed) {
            isConfirmed = true
            place.app.teams.confirm(view.id, facts)
        },
        secondary = StepAction(t("Not my team"), isEnabled = !isConfirmed) { isLeaving = true },
        note = place.offlineNote().takeIf { isConfirmed }?.let { { StepNotes(it) } },
    ) {
        StepFacts(
            listOfNotNull(
                StepFact(t("Team"), view.title),
                StepFact(t("Server"), place.server.nameForTeams),
                StepFact(t("Owner"), nameOf(request.owner)),
                StepFact(t("Approved by"), nameOf(request.approver)),
                if (place.server.isOfficial) null else StepFact(t("Who can decrypt"), facts.whoCanDecrypt, isBelow = true),
                facts.fingerprint?.takeIf { !place.server.isOfficial && facts.isRecoverable }?.let {
                    fingerprintFact(
                        it,
                        label = t("Company recovery key fingerprint"),
                        note = t("It should match the one your IT published."),
                    )
                },
            ),
        )
    }
    if (isLeaving) {
        StepDialog(
            activity = place.activity,
            title = YuyuTeamStrings.tf("Leave %@?", view.title),
            text = t("This phone’s team keys are cleared. Your own computers and sessions aren’t affected."),
            confirm = StepAction(t("Leave and clear")) {
                place.app.teams.giveUp(view.id)
                place.app.teams.leave()
            },
            cancel = StepAction(YuyuStrings.t("Cancel"), settles = false) { isLeaving = false },
        )
    }
}

private val TeamFacts.whoCanDecrypt: String
    get() = YuyuTeamStrings.t(
        if (isRecoverable) "Your company can recover it. Two people must approve." else "Only members’ devices",
    )

/** What became of the last request, and how to go on. */
@Composable
private fun LastRequestPage(place: ErrandPlace, last: EndedRequest) {
    val t = YuyuTeamStrings::t
    val app = place.app
    when (last.reason) {
        RequestEnd.EXPIRED -> EndPage(place, Reach.Late, last.titleText, last.explanation(place.server.isOfficial))
        RequestEnd.DECLINED -> EndPage(
            place,
            reach = Reach.Cut,
            title = last.titleText,
            text = last.explanation(place.server.isOfficial),
            other = StepAction(t("Back to my computer")) {
                app.teams.leave()
                app.backToMyComputers()
            }.takeUnless { last.isByMe },
        )
        RequestEnd.DIFFERENT, RequestEnd.UNCONFIRMED -> EndPage(place, Reach.Cut, last.titleText, last.explanation(place.server.isOfficial))
        RequestEnd.CHANGED -> StepPage(
            reach = Reach.Cut,
            marks = YuyuIcon.Phone to YuyuIcon.Users,
            title = last.titleText,
            lead = last.explanation(place.server.isOfficial),
            primary = StepAction(t("Got it"), run = app.teams::leave),
        ) {
            val before = last.before
            val now = last.now
            if (!place.server.isOfficial && before != null && now != null) ChangedFacts(before, now)
        }
    }
}

/** What is not the same any more: what it was and what it is. */
@Composable
internal fun ChangedFacts(before: TeamFacts, now: TeamFacts) {
    val t = YuyuTeamStrings::t
    val isWho = before.isRecoverable != now.isRecoverable
    fun fact(label: String, facts: TeamFacts): StepFact = when {
        isWho -> StepFact(label, facts.whoCanDecrypt, isBelow = true)
        facts.fingerprint != null -> fingerprintFact(facts.fingerprint!!, label)
        else -> StepFact(label, t("None"), isBelow = true)
    }
    Text(
        text = t(if (isWho) "Who can decrypt" else "Company recovery key fingerprint"),
        style = YuyuType.facts,
        color = Palette.colors.ink2,
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 8.dp),
    )
    StepFacts(listOf(fact(t("Before you joined"), before), fact(t("Now"), now)))
}

/** What became of a request, in a few words. */
internal val EndedRequest.titleText: String
    get() = when (reason) {
        RequestEnd.EXPIRED -> YuyuTeamStrings.t("This request expired")
        RequestEnd.DECLINED -> if (isByMe) {
            YuyuTeamStrings.t("You declined this phone on another device")
        } else {
            YuyuTeamStrings.tf("%@ didn’t approve this phone", (byName ?: YuyuTeamStrings.t("the team owner or an admin")).asStart)
        }
        RequestEnd.DIFFERENT -> YuyuTeamStrings.t("Stopped. This phone didn’t join.")
        RequestEnd.UNCONFIRMED -> YuyuTeamStrings.t("Couldn’t confirm which device approved this phone")
        RequestEnd.CHANGED -> YuyuTeamStrings.t("Team details changed since you joined")
    }

internal fun EndedRequest.explanation(hosted: Boolean): String? = when (reason) {
    RequestEnd.EXPIRED ->
        "Nobody approved it within 48 hours. You don’t need to join again. Just request once more."
    RequestEnd.DECLINED ->
        "Check with them first. You can request again if you need to.".takeUnless { isByMe }
    RequestEnd.DIFFERENT ->
        if (hosted) YuyuTeamStrings.hostedJoinMismatch else "These numbers no longer work, and this phone got nothing. Request again and check once more. If they still don’t match, tell your company’s IT."
    RequestEnd.UNCONFIRMED ->
        if (hosted) YuyuTeamStrings.hostedUnproven else "So the approval wasn’t accepted, and the keys of this request were deleted from this phone. Request again, then check the security code. If it happens again, contact your company’s IT."
    RequestEnd.CHANGED ->
        if (hosted) YuyuTeamStrings.hostedChanged else "We stopped and cleared this phone’s team keys. Don’t use this invite again. Tell whoever invited you and your company’s IT."
}?.let(YuyuTeamStrings::t)

/** A request came to nothing, and asking again is all it takes. */
@Composable
private fun EndPage(place: ErrandPlace, reach: Reach, title: String, text: String?, other: StepAction? = null) {
    val app = place.app
    StepPage(
        reach = reach,
        marks = YuyuIcon.Phone to YuyuIcon.Users,
        title = title,
        lead = text,
        primary = StepAction(YuyuTeamStrings.t("Request again")) { app.teams.ask(place.view.id) },
        secondary = other ?: notNow(app),
        plain = notNow(app).takeIf { other != null },
        note = { StepNotes(place.offlineNote()) },
    )
}

/** Why this phone could not even ask. */
@Composable
private fun AskTroublePage(place: ErrandPlace, trouble: TeamTrouble) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val team = place.view.id
    val retry = { app.teams.ask(team) }
    when (trouble) {
        TeamTrouble.TOO_MANY_WAITING -> StepPage(
            reach = Reach.Cut,
            marks = YuyuIcon.Phone to YuyuIcon.Users,
            title = t("5 of your devices are already waiting"),
            lead = t("Withdraw the ones you don’t need, then request again."),
            primary = StepAction(t("View requests")) { app.teams.begin(TeamErrand.OwnRequests(team)) },
            secondary = notNow(app),
        )
        TeamTrouble.TOO_MANY_DEVICES -> StepPage(
            reach = Reach.Cut,
            marks = YuyuIcon.Phone to YuyuIcon.Users,
            title = YuyuTeamStrings.tf("You’ve reached the device limit in %@", place.view.title),
            lead = t("Each person can have 20. Revoke one you don’t use on an approved device or on the web, then request again."),
            primary = StepAction(t("Got it"), run = app.teams::leave),
        )
        TeamTrouble.GONE -> StepPage(
            reach = Reach.Cut,
            marks = YuyuIcon.Phone to YuyuIcon.Users,
            title = t("This invite is no longer valid"),
            lead = t("It expired or was withdrawn. Ask whoever invited you for a new one."),
            primary = StepAction(t("Back to my computer")) {
                app.teams.leave()
                app.teams.readSoon()
                app.backToMyComputers()
            },
        )
        TeamTrouble.RESTORING -> {
            WhileShown(app, team) {
                delay(RESTORING_PAUSE_MS)
                retry()
            }
            TroublePage(place, trouble, retry = null)
        }
        TeamTrouble.STOPPED -> LaunchedEffect(Unit) { app.teams.leave() }
        else -> TroublePage(place, trouble, retry)
    }
}

/** Takes back requests of the user's other devices, of which only so many may wait at a time. */
@Composable
internal fun OwnRequestsPage(place: ErrandPlace) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val view = place.view
    val now = rememberNow()
    val own = view.waiting.filter { it.isMine }
    LookAfterWaiting(app, view.id, LISTING_PAUSE_MS)
    val withdrawing = own.associate { it.request to place.progressOf(TeamTask.Kind.WITHDRAW, it.request) }
    val stuck = withdrawing.values.firstNotNullOfOrNull { (it as? TeamProgress.Stuck)?.trouble }
    StepPage(
        reach = null,
        title = t("Waiting for device approval"),
        lead = t("Withdraw the ones you don’t need, then request again."),
        onBack = { app.teams.begin(TeamErrand.Enter(view.id)) },
        primary = StepAction(t("Request again"), isEnabled = own.size < MOST_WAITING) {
            app.teams.begin(TeamErrand.Enter(view.id))
            app.teams.ask(view.id)
        },
        secondary = notNow(app),
        note = {
            StepNotes(
                withdrawing.values.firstNotNullOfOrNull { place.offlineNote(it) } ?: place.offlineNote(),
                stuck?.let { troubleText(it, place.server.isOfficial) },
            )
        },
    ) {
        StepChoices(
            own.map { device ->
                StepChoice(
                    icon = device.kind.icon,
                    title = device.kind.label,
                    detail = device.detail(now),
                    code = device.fingerprint.shortened(),
                    action = t("Withdraw request"),
                    isBusy = withdrawing[device.request] is TeamProgress.Running,
                    onClick = { app.teams.withdraw(view.id, device.request) },
                )
            },
        )
    }
}

/**
 * Goes on without the devices that are in, once the user is sure that none of them is at hand. When all that is left
 * is what this phone itself was before, there is nothing to look for.
 */
@Composable
internal fun WithoutDevicesPage(place: ErrandPlace) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val view = place.view
    val replacing = place.progressOf(TeamTask.Kind.REPLACE)
    val own = view.devices.filterNot { it.isThisPhone }
    if (replacing is TeamProgress.Done || own.isEmpty()) {
        LaunchedEffect(Unit) { app.teams.begin(TeamErrand.Enter(view.id)) }
        return
    }
    if (view.isOwnedByMe) {
        RecoveryCodePage(place)
        return
    }
    val trouble = (replacing as? TeamProgress.Stuck)?.trouble
    if (trouble == TeamTrouble.SIGN_IN_AGAIN) {
        SignInOncePage(place) { app.teams.begin(TeamErrand.WithoutDevices(view.id)) }
        return
    }
    val isOnlyThisPhone = view.otherDevices.isEmpty()
    StepPage(
        reach = Reach.Cut,
        marks = YuyuIcon.Phone to when {
            isOnlyThisPhone -> YuyuIcon.Users
            own.any { it.kind == TeamDeviceKind.COMPUTER } -> YuyuIcon.Computer
            else -> YuyuIcon.Phone
        },
        title = t(if (isOnlyThisPhone) "This phone is already on the device list" else "Don’t have your old devices?"),
        lead = t(
            if (isOnlyThisPhone) {
                "Its keys were deleted, so that entry doesn’t work any more. Revoke it, then request again and check once more."
            } else {
                "Revoke them first, then check a security code with the owner or an admin."
            },
        ),
        primary = StepAction(
            label = YuyuTeamStrings.count(
                own.size,
                "Revoke this one and request again",
                "Revoke these %@ and request again",
            ),
            style = YuyuButtonStyle.Danger,
            isBusy = replacing is TeamProgress.Running,
        ) { app.teams.replace(view.id, own.map { it.id }.toSet()) },
        secondary = if (isOnlyThisPhone) {
            notNow(app)
        } else {
            StepAction(t("Keep looking"), settles = false) { app.teams.begin(TeamErrand.Enter(view.id)) }
        },
        note = {
            StepNotes(place.offlineNote(replacing), trouble?.let { troubleText(it, place.server.isOfficial) })
        },
    ) {
        StepFacts(
            own.map {
                StepFact(
                    label = it.kind.label,
                    value = YuyuTeamStrings.tf("Approved %@", dayText(it.approvedAtMs)),
                    icon = it.kind.icon,
                )
            },
        )
    }
}

/** The team belongs to the user, so nobody else can let them in again. */
@Composable
private fun RecoveryCodePage(place: ErrandPlace) {
    val t = YuyuTeamStrings::t
    var isOpen by rememberSaveable { mutableStateOf(false) }
    StepPage(
        reach = Reach.Asking,
        marks = YuyuIcon.Phone to YuyuIcon.Computer,
        title = t("Use your team recovery code"),
        lead = YuyuTeamStrings.tf(RECOVERING, place.view.title),
        primary = StepAction(t("Got it"), run = place.app.teams::leave),
    ) {
        if (!place.server.isOfficial) StepDisclosure(
            title = t("Don’t have the recovery code either?"),
            isOpen = isOpen,
            onToggle = { isOpen = !isOpen },
            text = t("If only members can decrypt this team, nobody can recover it. If your company can, ask your IT."),
        )
    }
}

/** What holds up a request that goes on by itself after that. */
private fun ErrandPlace.waitingNote(request: RequestView?): String? = blocker ?: offlineNote()?.let {
    if (request?.expiresAtMs == null) {
        it
    } else {
        YuyuTeamStrings.tf("Can’t reach %@. Your request is still there and picks up once you’re back.", server.nameInText)
    }
}

internal val TeamView.isOwnedByMe: Boolean get() = role == TeamRole.OWNER

/** Enough for the dots to become a check. */
private const val IN_MS = 520L
private const val CODE_PIXELS = 720
private val SMALLEST_CODE = 176.dp
private val EASY_CODE = 210.dp
private val LARGEST_CODE = 244.dp
private const val COMPARING_CLOCK_MS = 5_000L
private const val RESTORING_PAUSE_MS = 10 * 60_000L
private const val LISTING_PAUSE_MS = 10_000L
private const val FRESH_MINUTES = 47 * 60L

/** As many devices of one person may wait in a team. */
private const val MOST_WAITING = 5
