package com.anzhiyu.yuyucode.android.ui.teams

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.provider.Settings
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.system.BiometricHelper
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.FadesIn
import com.anzhiyu.yuyucode.android.ui.common.StepFact
import com.anzhiyu.yuyucode.android.ui.common.stepBlockColor
import com.anzhiyu.yuyucode.kit.teams.DeviceCheck
import com.anzhiyu.yuyucode.kit.teams.HandledDevice
import com.anzhiyu.yuyucode.kit.teams.OtherCheck
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TypedDigits
import com.anzhiyu.yuyucode.kit.teams.WaitingDevice

// How people and devices are called in a sentence.

/** Capitalizes what may be a role in the place of a name. */
internal val String.asStart: String get() = replaceFirstChar { it.titlecase() }

internal val TeamDeviceKind.inText: String
    get() = YuyuTeamStrings.t(if (this == TeamDeviceKind.PHONE) "phone" else "computer")

/** Whom this phone compares digits with, or on which device of the user's own. */
internal val DeviceCheck.who: String
    get() = when {
        isMine -> YuyuTeamStrings.t(if (kind == TeamDeviceKind.PHONE) "your other phone" else "your computer")
        else -> name ?: roleInText(isOwner)
    }

/** The same with the role that lets them do this. */
internal val DeviceCheck.whoAndRole: String
    get() = if (name == null) who.asStart else YuyuTeamStrings.tf("%@ (%@)", who, YuyuTeamStrings.t(if (isOwner) "Owner" else "Admin"))

internal val WaitingDevice.who: String get() = name ?: YuyuTeamStrings.t("the new member")

/** Who else let a device in. */
internal val HandledDevice.byWhom: String get() = byName ?: roleInText(isByOwner)

/** Who else compares digits with a device. */
internal val OtherCheck.byWhom: String get() = byName ?: roleInText(isByOwner)

/** What lets somebody whose name nobody knows let others in. */
private fun roleInText(isOwner: Boolean): String = YuyuTeamStrings.t(if (isOwner) "the team owner" else "an admin")

// Fingerprints and digits.

/** Digits one after another, as a screen reader is to say them. */
internal val String.spokenDigits: String get() = toList().joinToString(" ")

internal val String.spokenFingerprint: String get() = split(' ').joinToString(", ") { it.spokenDigits }

/** A fingerprint in lines of three groups. */
internal val String.inLines: String get() = split(' ').chunked(3).joinToString("\n") { it.joinToString("  ") }

/** The first groups of a fingerprint, which are enough to tell a few devices apart. */
internal fun String.shortened(groups: Int = 2): String = split(' ').take(groups).joinToString(" ") + "…"

internal fun fingerprintFact(
    fingerprint: String,
    label: String = YuyuTeamStrings.t("Device fingerprint"),
    note: String? = null,
) = StepFact(label, fingerprint.inLines, spoken = fingerprint.spokenFingerprint, isMono = true, note = note)

/**
 * The digits to compare, a group in each row, or room for them until they are there. They appear together. They and a
 * line below them are seen at once as far as there is [room] for that.
 */
@Composable
internal fun DigitRows(digits: String?, room: Dp?) {
    val colors = Palette.colors
    val groups = digits?.split(' ').orEmpty()
    val rowHeight = room?.minus(LINE_BELOW)?.div(TypedDigits.GROUPS)?.coerceIn(LOWEST_ROW, HIGHEST_ROW) ?: HIGHEST_ROW
    // Beside each other they need more room than large type leaves.
    val isStacked = LocalDensity.current.fontScale > 1.4f
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(stepBlockColor()),
    ) {
        repeat(TypedDigits.GROUPS) { index ->
            if (index > 0) HorizontalDivider(Modifier.padding(start = 16.dp), thickness = 0.5.dp, color = colors.line)
            val name = groupName(index)
            val group = groups.getOrNull(index)
            val label = @Composable { Text(text = name, style = YuyuType.facts, color = colors.ink2) }
            val shown = @Composable {
                if (group != null) {
                    FadesIn {
                        Text(
                            text = group,
                            style = YuyuType.mono.copy(fontSize = 30.sp, lineHeight = 38.sp, letterSpacing = 3.sp),
                            color = colors.ink,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
            }
            val row = Modifier
                .fillMaxWidth()
                .heightIn(min = rowHeight)
                .clearAndSetSemantics { contentDescription = listOfNotNull(name, group?.spokenDigits).joinToString(", ") }
                .padding(horizontal = 16.dp, vertical = 6.dp)
            if (isStacked) {
                Column(modifier = row, horizontalAlignment = Alignment.CenterHorizontally) {
                    label()
                    shown()
                }
            } else {
                Row(modifier = row, verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { label() }
                    shown()
                    Box(Modifier.weight(1f))
                }
            }
        }
    }
}

internal fun groupName(index: Int): String = YuyuTeamStrings.tf("Group %@", index + 1)

// Time.

/** This sentence, and how long there is until [untilMs] while that is more than nothing. */
internal fun String.withTimeLeft(untilMs: Long, nowMs: Long): String {
    val minutes = minutesLeft(untilMs, nowMs)
    return if (minutes > 0) YuyuTeamStrings.tf("%@ %@ min left.", this, minutes) else this
}

/** "today 9:31", and the day once that is another one. */
internal fun momentText(atMs: Long): String =
    if (isToday(atMs)) YuyuTeamStrings.tf("Today %@", clockText(atMs)) else "${dayText(atMs)} ${clockText(atMs)}"

// Reminding somebody.

/** Sends a sentence to somebody with whichever app the user picks. */
internal class Reminding(private val remindedAtMs: Long?, val open: () -> Unit) {
    /** When that was last done, once an app was picked for it. */
    fun lastTime(nowMs: Long): String? = remindedAtMs?.let { YuyuTeamStrings.tf("Reminded %@", agoText(it, nowMs)) }
}

/** Asks somebody for their part in [request] with [text]. */
@Composable
internal fun rememberReminding(app: AppModel, request: String?, text: String): Reminding {
    val context = LocalContext.current
    val reminded by app.teams.reminded.collectAsState()
    val currentRequest by rememberUpdatedState(request)
    DisposableEffect(context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                currentRequest?.let(app.teams::noteReminder)
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(ACTION_REMINDED), ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }
    return Reminding(reminded[request]) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        // The system adds which app was picked, so this one has to be open to changes. Only this app gets it.
        val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val picked = PendingIntent.getBroadcast(
            context,
            0,
            Intent(ACTION_REMINDED).setPackage(context.packageName),
            PendingIntent.FLAG_UPDATE_CURRENT or mutable,
        )
        context.startActivity(Intent.createChooser(send, null, picked.intentSender))
    }
}

// Making sure that it is the user.

/** Has the user show that it is them before something that gives access away. */
internal class OwnerCheck(private val app: AppModel, private val activity: AppCompatActivity) {
    /** There is nothing on this phone to show it with, which has to change first. */
    var lacksLock by mutableStateOf(false)
        private set

    fun before(title: String, block: () -> Unit) {
        lacksLock = !BiometricHelper.isAvailable(activity)
        if (!lacksLock) app.lock.confirmSensitiveAction(activity, title) { isOwner -> if (isOwner) block() }
    }

    fun lookAgain() {
        if (lacksLock) lacksLock = !BiometricHelper.isAvailable(activity)
    }

    fun openSettings() = activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
}

@Composable
internal fun rememberOwnerCheck(app: AppModel, activity: AppCompatActivity): OwnerCheck {
    val check = remember(app, activity) { OwnerCheck(app, activity) }
    LifecycleResumeEffect(check) {
        check.lookAgain()
        onPauseOrDispose {}
    }
    return check
}

/** Why something the user asked for was not done, in one line. */
internal fun troubleText(trouble: TeamTrouble, hosted: Boolean): String = YuyuTeamStrings.t(
    when (trouble) {
        TeamTrouble.UPDATE_REQUIRED -> YuyuTeamStrings.updateRequired
        TeamTrouble.RESTORING -> if (hosted) YuyuTeamStrings.hostedRestoring else "Your company is restoring the server"
        TeamTrouble.STOPPED -> "Team actions are paused for safety"
        TeamTrouble.TOO_OFTEN -> "That was too quick. Try again in a bit."
        TeamTrouble.CHANGED -> "Someone else just changed the team. Try once more."
        TeamTrouble.OTHER_PROJECT ->
            "The project this person would join has changed, so nothing was approved. Check the one shown now, then approve again."
        TeamTrouble.STORAGE -> "This phone can’t store team keys right now"
        else -> if (hosted) YuyuTeamStrings.hostedRetryOne else "This can’t be done right now. Try again in a bit, and ask your company’s IT if it keeps happening."
    },
)

private const val ACTION_REMINDED = "com.anzhiyu.yuyucode.android.TEAM_REMINDED"
private val LOWEST_ROW = 50.dp
private val HIGHEST_ROW = 68.dp
private val LINE_BELOW = 48.dp
