package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.LettingIn
import com.anzhiyu.yuyucode.android.app.LettingInEnd
import com.anzhiyu.yuyucode.android.app.TeamErrand
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.Reach
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepFact
import com.anzhiyu.yuyucode.android.ui.common.StepFacts
import com.anzhiyu.yuyucode.android.ui.common.StepPage
import com.anzhiyu.yuyucode.android.ui.common.StepRemark
import com.anzhiyu.yuyucode.kit.teams.ApprovalCheck
import com.anzhiyu.yuyucode.kit.teams.HandledDevice
import com.anzhiyu.yuyucode.kit.teams.JoinedBy
import com.anzhiyu.yuyucode.kit.teams.OtherCheck
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceView
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.TeamWait
import com.anzhiyu.yuyucode.kit.teams.TypedDigits
import com.anzhiyu.yuyucode.kit.teams.WaitingDevice
import kotlinx.coroutines.delay

/** Letting in the device that sent [request] by comparing digits: from starting that to how it ended. */
@Composable
internal fun LetInPages(place: ErrandPlace, request: String) {
    val app = place.app
    val view = place.view
    val state = app.teams.letIn(request)
    val waiting = view.waiting.firstOrNull { it.request == request }
    val device = waiting ?: state.device
    if (device == null) {
        GonePage(place)
        return
    }
    val handled = view.handled.firstOrNull { it.request == request }
    val approving = place.progressOf(TeamTask.Kind.APPROVE, request)
    val declining = place.progressOf(TeamTask.Kind.DECLINE, request)
    val troubles = listOf(place.progressOf(TeamTask.Kind.CHECK, request), approving)
        .mapNotNull { (it as? TeamProgress.Stuck)?.trouble }
    val check = waiting?.check
    val isApprovedByMe = handled?.let { it.isApproved && it.isByMe } == true
    val end = state.end ?: when {
        TeamTrouble.DIFFERENT in troubles -> LettingInEnd.OTHER_DEVICE
        TeamTrouble.TIMED_OUT in troubles || check?.isOver == true -> LettingInEnd.TIMED_OUT
        else -> null
    }
    val newer = view.waiting.filter { it.account == device.account && it.kind == device.kind && it.askedAtMs > device.askedAtMs }

    when {
        approving is TeamProgress.Done || (approving != null && isApprovedByMe) ->
            ApprovedPages(place, device, text = device.afterDigits(view))
        end != null -> {
            // This phone can do nothing more about it, so only this page still speaks of it.
            LaunchedEffect(end) { app.teams.endLettingIn(view.id, request, end) }
            when (end) {
                LettingInEnd.OTHER_DIGITS -> OtherDigitsPage(place, device)
                LettingInEnd.OTHER_DEVICE -> OtherDevicePage(place, device.kind)
                LettingInEnd.TIMED_OUT -> TimedOutPage(place, device)
            }
        }
        declining is TeamProgress.Done || handled?.let { !it.isApproved && it.isByMe } == true ->
            if (device.isMine) NotMinePage(place) else LaunchedEffect(Unit) { app.teams.leave() }
        handled != null -> AlreadyApprovedPage(place, handled)
        !device.isMine && (!view.isManagedByMe || TeamTrouble.NOT_ALLOWED in troubles) -> NotAllowedPage(place)
        waiting == null -> newer.maxByOrNull { it.askedAtMs }?.let { AskedAgainPage(place, it) } ?: GonePage(place)
        waiting.needsLead || TeamTrouble.NEEDS_LEAD in troubles -> LeadNeededPage(place, waiting)
        TeamTrouble.ELSEWHERE in troubles -> CheckedElsewherePage(place, waiting)
        TeamTrouble.CODE_ANSWERED in troubles -> CodeAnsweredPage(place, waiting)
        check == null -> StartPage(place, waiting)
        !check.isReady -> AwaitDigitsPage(place, waiting, check)
        else -> TypingPage(place, waiting, check, state)
    }
}

/** Why nothing can be signed in the team for now, or null when it can. */
internal val ErrandPlace.blocker: String?
    get() = when {
        view.stop != null -> troubleText(TeamTrouble.STOPPED, server.isOfficial)
        view.isRestoring -> troubleText(TeamTrouble.RESTORING, server.isOfficial)
        else -> null
    }

/** What holds up something that the user asked for, or why it was not done. */
internal fun ErrandPlace.noteOn(progress: TeamProgress?): String? = when {
    (progress as? TeamProgress.Running)?.waitsFor == TeamWait.KEYS ->
        YuyuTeamStrings.t("The team’s keys are updating. Approval continues when that’s done.")
    progress is TeamProgress.Stuck -> troubleText(progress.trouble, server.isOfficial)
    else -> offlineNote(progress)
}

/** Whose device it is and what comes of letting it in, before anything is compared. */
@Composable
private fun StartPage(place: ErrandPlace, device: WaitingDevice) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val view = place.view
    val starting = place.progressOf(TeamTask.Kind.CHECK, device.request)
    val declining = place.progressOf(TeamTask.Kind.DECLINE, device.request)
    val isBusy = starting is TeamProgress.Running || declining is TeamProgress.Running
    StepPage(
        reach = Reach.Asking,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = if (device.isMine) {
            YuyuTeamStrings.tf("Approve this %@?", device.kind.inText)
        } else {
            YuyuTeamStrings.tf(if (device.isPhone) "Approve %@’s phone?" else "Approve %@’s computer?", device.who)
        },
        lead = if (device.isMine) {
            YuyuTeamStrings.tf(
                "Once approved, it joins %@ as you. First check 3 groups of digits, with both devices in front of you.",
                view.title,
            )
        } else {
            YuyuTeamStrings.tf(
                "Once approved, it can open what’s in %@. First check 3 groups of digits with %@, on a call or in person.",
                view.title,
                device.who,
            )
        },
        primary = StepAction(
            t("Start security check"),
            isEnabled = place.blocker == null && !isBusy,
            isBusy = starting is TeamProgress.Running,
        ) { app.teams.startCheck(view.id, device.request) },
        secondary = StepAction(
            t(if (device.isMine) "Not mine" else "Decline"),
            isEnabled = !isBusy,
            isBusy = declining is TeamProgress.Running,
        ) { app.teams.decline(view.id, device.request) },
        onBack = app.teams::leave,
        note = {
            StepNotes(
                place.blocker
                    ?: place.noteOn(starting)
                    ?: place.noteOn(declining)
                    ?: t("Start once you’re on the call. You’ll have 10 minutes.").takeUnless { device.isMine },
            )
        },
    ) {
        DeviceFacts(place, device)
        when {
            device.isReplacement -> StepRemark(
                YuyuTeamStrings.tf(
                    "All of %@’s earlier devices were revoked. Make sure it’s really them before you check.",
                    device.who,
                ),
            )
            device.joinedBy == JoinedBy.APP_LINK ->
                StepRemark(t("It’s quickest on the computer that sent the invite. Here you’ll check 3 groups of digits."))
        }
    }
}

internal val WaitingDevice.isPhone: Boolean get() = kind == TeamDeviceKind.PHONE

/** What is known about [device], to compare it with what the other side says. */
@Composable
internal fun DeviceFacts(place: ErrandPlace, device: WaitingDevice) {
    val t = YuyuTeamStrings::t
    val me = place.view.members.firstOrNull { it.isMe }?.name
    StepFacts(
        listOfNotNull(
            StepFact(t("Kind"), device.kind.label),
            StepFact(t("Account"), YuyuTeamStrings.tf("%@ (%@)", personName(me, place.server.isOfficial), t("You"))).takeIf { device.isMine },
            device.joinedBy?.let { StepFact(t("Joined with"), it.label) },
            place.view.projectName(device)?.let { StepFact(YuyuTeamStrings.invitedProject, it) },
            StepFact(t("Requested"), momentText(device.askedAtMs)),
            fingerprintFact(device.fingerprint),
        ),
    )
}

/** The project that comes with the invitation of [device], for who may know of it. */
private fun TeamView.projectName(device: WaitingDevice): String? =
    device.project?.let { id -> projects.firstOrNull { it.id == id }?.name }

/** This phone has begun, and the other device has yet to show its digits. */
@Composable
private fun AwaitDigitsPage(place: ErrandPlace, device: WaitingDevice, check: ApprovalCheck) {
    val app = place.app
    val team = place.view
    val now = rememberNow(CHECKING_CLOCK_MS)
    LookAtCheck(place, device)
    SaysTimeLeft(check.endsAtMs(now), now)
    StepPage(
        reach = Reach.Connecting,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = if (device.isMine) {
            YuyuTeamStrings.tf("Waiting for the code…", device.kind.inText)
        } else {
            YuyuTeamStrings.tf("Waiting for %@’s code…", device.who)
        },
        lead = if (device.isMine) {
            YuyuTeamStrings.tf(
                "On the new %@, open %@ and choose Show 3-group security code.",
                device.kind.inText,
                team.title,
            )
        } else {
            YuyuTeamStrings.tf("Ask them to open %@ and tap Show 3-group security code.", team.title)
        }.withTimeLeft(check.endsAtMs(now), now),
        secondary = notNow(app),
        note = { StepNotes(place.offlineNote()) },
    )
}

/** Finds out whether the other device shows its digits, or whether nothing comes of that any more. */
@Composable
private fun LookAtCheck(place: ErrandPlace, device: WaitingDevice) {
    val app = place.app
    val team = place.view.id
    WhileShown(app, team, device.request) {
        while (true) {
            if (app.teams.lookAtCheck(team, device.request) == TeamTrouble.DIFFERENT) {
                app.teams.endLettingIn(team, device.request, LettingInEnd.OTHER_DEVICE)
            }
            delay(COMPARING_PAUSE_MS)
        }
    }
}

/** Takes the digits that the other side reads out, and says of each group whether it is right. */
@Composable
private fun TypingPage(place: ErrandPlace, device: WaitingDevice, check: ApprovalCheck, state: LettingIn) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val view = place.view
    val now = rememberNow(CHECKING_CLOCK_MS)
    val owner = rememberOwnerCheck(app, place.activity)
    val approving = place.progressOf(TeamTask.Kind.APPROVE, device.request)
    val isApproving = approving is TeamProgress.Running
    val groups = TypedDigits.groups(state.typed)
    val isRight = { group: Int, typed: String -> app.teams.isRight(device.request, group, typed) }
    val rights = groups.mapIndexed { index, typed -> typed.length == TypedDigits.GROUP_SIZE && isRight(index, typed) }
    val wrong = groups.indices.firstOrNull { groups[it].length == TypedDigits.GROUP_SIZE && !rights[it] }
    val areAllRight = rights.all { it }
    val hasLittleTime = minutesLeft(check.endsAtMs(now), now) in 1 until FEW_MINUTES
    // The request may be taken back or let in by somebody else meanwhile.
    LookAfterWaiting(app, view.id)
    SaysTimeLeft(check.endsAtMs(now), now)

    fun approve() = owner.before(t("Confirm it’s you before approving this device")) {
        app.teams.approve(view.id, device.request, groups, device.project)
    }
    StepPage(
        reach = null,
        title = if (device.isMine) {
            YuyuTeamStrings.tf("Enter what the new %@ shows", device.kind.inText)
        } else {
            YuyuTeamStrings.tf("Type what %@ reads out", device.who)
        },
        lead = t(
            if (device.isMine) {
                "Enter the 3 groups in order. You can’t skip this."
            } else {
                "Ask them to read the 3 groups in order. You can’t skip this."
            },
        ),
        primary = when {
            owner.lacksLock -> StepAction(t("Open Settings"), run = owner::openSettings)
            else -> StepAction(
                label = when {
                    isApproving -> t("Approving…")
                    approving is TeamProgress.Stuck -> t("Try again")
                    else -> device.approveLabel
                },
                isEnabled = areAllRight && place.blocker == null,
                isBusy = isApproving,
                run = ::approve,
            )
        },
        plain = StepAction(t("They really don’t match"), isEnabled = !isApproving) {
            app.teams.endLettingIn(view.id, device.request, LettingInEnd.OTHER_DIGITS)
        },
        onBack = app.teams::leave,
        note = {
            StepNotes(
                place.blocker
                    ?: t("Set a screen lock first").takeIf { owner.lacksLock }
                    ?: place.noteOn(approving),
            )
        },
    ) {
        DigitFields(
            typed = state.typed,
            rights = rights,
            hint = DigitHint(
                text = when {
                    wrong != null && device.isMine -> YuyuTeamStrings.tf(
                        "Group %@ doesn’t match. Look at the new %@ again, in case you mistyped it.",
                        wrong + 1,
                        device.kind.inText,
                    )
                    wrong != null -> YuyuTeamStrings.tf(
                        "Group %@ doesn’t match. Ask them to read it again, in case you misheard.",
                        wrong + 1,
                    )
                    areAllRight -> t("All 3 groups match")
                    else -> t("A match moves you to the next group.").takeUnless { hasLittleTime }
                },
                isWrong = wrong != null,
                timeLeft = timeLeft(check.endsAtMs(now), now).takeIf { hasLittleTime },
            ),
            isOpen = !isApproving,
            onType = { state.typed = TypedDigits.after(state.typed, it, isRight) },
        )
        if (approving == TeamProgress.Stuck(TeamTrouble.OTHER_PROJECT)) {
            StepFacts(
                listOf(StepFact(YuyuTeamStrings.invitedProject, view.projectName(device) ?: t("None"))),
                modifier = Modifier.padding(top = 12.dp),
            )
        }
    }
}

/** What the button says that lets [this] in. A long name would not fit, and is in the title. */
private val WaitingDevice.approveLabel: String
    get() = when {
        isMine || who.length + who.count { it.code > LAST_NARROW } > LONG_NAME ->
            YuyuTeamStrings.tf("Approve this %@", kind.inText)
        else -> YuyuTeamStrings.tf(if (isPhone) "Approve %@’s phone" else "Approve %@’s computer", who)
    }

/** What is left to do on the other side once its digits were right. */
private fun WaitingDevice.afterDigits(view: TeamView): String = if (isMine) {
    YuyuTeamStrings.tf("Now choose “They match” on the new %@. Then it can open %@.", kind.inText, view.title)
} else {
    YuyuTeamStrings.tf(
        "Tell %@ the numbers match, so they can tap “They match”. After that, their %@ can open %@.",
        who,
        kind.inText,
        view.title,
    )
}

/** It is in. When it was the user's own, a phone they had before may have no more use. */
@Composable
internal fun ApprovedPages(place: ErrandPlace, device: WaitingDevice, text: String) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val view = place.view
    val now = rememberNow()
    var asksAboutOld by remember { mutableStateOf(false) }
    // What the page asks about stays the same while it is there.
    val old = remember { if (device.isMine) view.formerPhone(device) else null }
    if (asksAboutOld && old != null) {
        OldPhonePage(place, old)
        return
    }
    val next = view.devicesToApprove(now).firstOrNull { !it.isMine && it.request != device.request && !it.needsLead }
    val done = StepAction(YuyuStrings.t("Done")) { if (old == null) app.teams.leave() else asksAboutOld = true }
    StepPage(
        reach = Reach.Done,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = t("Approved"),
        lead = text,
        primary = done,
        secondary = next?.takeUnless { device.isMine }?.let {
            StepAction(t("Next")) { app.teams.begin(TeamErrand.LetIn(view.id, it.request)) }
        },
    )
}

/** A phone of the user's that [new] may have taken the place of. This one only counts when there is no other. */
private fun TeamView.formerPhone(new: WaitingDevice): TeamDeviceView? {
    val phones = devices.filter { it.kind == TeamDeviceKind.PHONE && it.fingerprint != new.fingerprint }
    val others = phones.filterNot { it.isThisPhone }
    return others.minByOrNull { it.approvedAtMs } ?: phones.firstOrNull().takeIf { new.isPhone }
}

@Composable
private fun OldPhonePage(place: ErrandPlace, old: TeamDeviceView) {
    val t = YuyuTeamStrings::t
    val app = place.app
    var isRevoking by remember { mutableStateOf(false) }
    StepPage(
        reach = Reach.Asking,
        marks = YuyuIcon.Phone to YuyuIcon.Users,
        title = t("Still using your old phone?"),
        lead = YuyuTeamStrings.tf("If not, revoke it, so nobody can open %@ with it.", place.view.title),
        primary = StepAction(t("Still using it"), run = app.teams::leave),
        secondary = StepAction(
            t(if (old.isThisPhone) "Revoke this phone" else "Revoke old phone"),
            isEnabled = place.blocker == null,
        ) { isRevoking = true },
        note = { StepNotes(place.blocker) },
    ) {
        StepFacts(
            listOf(
                StepFact(
                    label = if (old.isThisPhone) t("This phone") else old.model ?: old.kind.label,
                    value = YuyuTeamStrings.tf("Approved %@", dayText(old.approvedAtMs)),
                    icon = old.kind.icon,
                ),
            ),
            modifier = Modifier.padding(top = 4.dp),
        )
    }
    if (isRevoking) {
        RevokeDialogs(app, place.activity, place.view, old, onDone = app.teams::leave, onClose = { isRevoking = false })
    }
}

/** The digits are not the same on both sides. */
@Composable
private fun OtherDigitsPage(place: ErrandPlace, device: WaitingDevice) {
    val text = if (place.server.isOfficial) {
        YuyuTeamStrings.t(YuyuTeamStrings.hostedMismatch)
    } else if (device.isMine) {
        YuyuTeamStrings.tf(
            "That %@ got nothing. Choose “They don’t match” on it, then request again and check once more. If they still don’t match, tell your company’s IT.",
            device.kind.inText,
        )
    } else {
        YuyuTeamStrings.tf(
            "That %@ got nothing. Ask %@ to tap “They don’t match”, then request again and check once more. If they still don’t match, tell your company’s IT.",
            device.kind.inText,
            device.who,
        )
    }
    EndedPage(place, device, YuyuTeamStrings.t("The numbers don’t match. Not approved."), text)
}

@Composable
private fun TimedOutPage(place: ErrandPlace, device: WaitingDevice) {
    val app = place.app
    val reminding = rememberReminding(
        app,
        device.request,
        YuyuTeamStrings.tf(
            "The check timed out. Open %@ in Yuyu Code, tap Request again, then let me know.",
            place.view.title,
        ),
    )
    val now = rememberNow()
    val done = StepAction(YuyuStrings.t("Done"), run = app.teams::leave)
    StepPage(
        reach = Reach.Late,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = YuyuTeamStrings.t("This check timed out"),
        lead = if (device.isMine) {
            YuyuTeamStrings.tf(
                "It wasn’t finished within 10 minutes, so it no longer counts. Choose Request again on the new %@ and start over.",
                device.kind.inText,
            )
        } else {
            YuyuTeamStrings.tf(
                "It wasn’t finished within 10 minutes, so it no longer counts. Ask %@ to request again, and start once you’re on the call.",
                device.who,
            )
        },
        primary = if (device.isMine) {
            done
        } else {
            StepAction(
                YuyuTeamStrings.tf("Remind %@", device.who),
                icon = YuyuIcon.Share,
                below = reminding.lastTime(now),
                run = reminding.open,
            )
        },
        secondary = done.takeUnless { device.isMine },
    )
}

/** Somebody asked with the user's own account, and it was not them. */
@Composable
internal fun NotMinePage(place: ErrandPlace) = EndedPage(
    place,
    device = null,
    title = YuyuTeamStrings.t("Not approved"),
    text = YuyuTeamStrings.t(
        if (place.server.isOfficial) YuyuTeamStrings.hostedNotMine else "Someone used your company account to add a device. Change your company password, then tell your IT.",
    ),
    button = YuyuTeamStrings.t("Got it"),
)

@Composable
private fun AlreadyApprovedPage(place: ErrandPlace, handled: HandledDevice) = EndedPage(
    place,
    device = null,
    title = if (handled.isByMe) {
        YuyuTeamStrings.t("You already approved it on another device")
    } else {
        YuyuTeamStrings.tf("%@ already approved it", handled.byWhom.asStart)
    },
    text = null,
    reach = Reach.Done,
)

@Composable
internal fun GonePage(place: ErrandPlace) = EndedPage(
    place,
    device = null,
    title = YuyuTeamStrings.t("This request is gone"),
    text = YuyuTeamStrings.t("It was withdrawn, or it expired."),
)

/** The device compares its digits with somebody else, or with another device of the user's. */
@Composable
private fun CheckedElsewherePage(place: ErrandPlace, device: WaitingDevice) {
    val other = device.otherCheck ?: OtherCheck()
    EndedPage(
        place,
        device,
        title = when {
            device.isMine -> YuyuTeamStrings.t("You’re already checking it on another device")
            other.isByMe -> YuyuTeamStrings.tf("You’re already checking with %@ on another device", device.who)
            else -> YuyuTeamStrings.tf("%@ is already checking with %@", other.byWhom.asStart, device.who)
        },
        text = null,
        button = YuyuTeamStrings.t("Got it"),
        reach = Reach.Asking,
    )
}

/** This phone read the code of the device before, and can only go on with that. */
@Composable
private fun CodeAnsweredPage(place: ErrandPlace, device: WaitingDevice) {
    val t = YuyuTeamStrings::t
    val app = place.app
    StepPage(
        reach = Reach.Cut,
        marks = YuyuIcon.Phone to device.kind.icon,
        title = t("This phone can’t check a code with it any more"),
        lead = t("Scan its code to go on, or request again on the new device."),
        primary = StepAction(t("Scan"), icon = YuyuIcon.Scan) {
            app.teams.begin(TeamErrand.Scan(place.view.id, device.request))
        },
        secondary = notNow(app),
    )
}

@Composable
private fun NotAllowedPage(place: ErrandPlace) = EndedPage(
    place,
    device = null,
    title = YuyuTeamStrings.t("You can’t approve devices any more"),
    text = YuyuTeamStrings.t("Ask the team owner or another admin."),
    button = YuyuTeamStrings.t("Got it"),
)

/** Only somebody who leads the project that comes with the invitation can let the device in. */
@Composable
private fun LeadNeededPage(place: ErrandPlace, device: WaitingDevice) {
    val lead = place.view.projects.firstOrNull { it.id == device.project }?.leads?.firstNotNullOfOrNull { it.name }
    EndedPage(
        place,
        device,
        title = if (device.isPhone) {
            YuyuTeamStrings.tf("Approve %@’s phone?", device.who)
        } else {
            YuyuTeamStrings.tf("Approve %@’s computer?", device.who)
        },
        text = YuyuTeamStrings.tf(
            "This invite includes a project, so %@ needs to approve it.",
            lead ?: device.invitedBy ?: YuyuTeamStrings.t("its lead"),
        ),
        button = YuyuTeamStrings.t("Got it"),
        reach = Reach.Asking,
    ) { DeviceFacts(place, device) }
}

/** The person asked once more, so what was begun here is about nothing any more. */
@Composable
private fun AskedAgainPage(place: ErrandPlace, newer: WaitingDevice) {
    val app = place.app
    StepPage(
        reach = Reach.Late,
        marks = YuyuIcon.Phone to newer.kind.icon,
        title = YuyuTeamStrings.tf("%@ requested again", if (newer.isMine) newer.title else newer.who.asStart),
        lead = YuyuTeamStrings.t("The earlier request no longer counts. Check the new one from the start."),
        primary = StepAction(YuyuTeamStrings.t("Open new request")) {
            app.teams.begin(TeamErrand.LetIn(place.view.id, newer.request))
        },
        secondary = notNow(app),
    )
}

/** How letting in a device ended, with nothing left to do about it here. */
@Composable
internal fun EndedPage(
    place: ErrandPlace,
    device: WaitingDevice?,
    title: String,
    text: String?,
    button: String = YuyuStrings.t("Done"),
    reach: Reach = Reach.Cut,
    content: @Composable () -> Unit = {},
) {
    StepPage(
        reach = reach,
        marks = YuyuIcon.Phone to (device?.kind?.icon ?: YuyuIcon.Devices),
        title = title,
        lead = text,
        primary = StepAction(button, run = place.app.teams::leave),
        content = content,
    )
}

private const val CHECKING_CLOCK_MS = 5_000L

/** From here on the time that is left is worth saying. */
private const val FEW_MINUTES = 3L

/** How wide a name may be to be in a button, in Latin letters. Chinese ones, which come after them, are twice as wide. */
private const val LONG_NAME = 20
private const val LAST_NARROW = 0x2E7F
