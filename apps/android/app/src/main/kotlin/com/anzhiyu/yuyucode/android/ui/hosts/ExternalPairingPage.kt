package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.ExternalPairing
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.Reach
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepPage
import com.anzhiyu.yuyucode.android.ui.common.StepWindow
import com.anzhiyu.yuyucode.android.ui.common.stepBlockColor
import com.anzhiyu.yuyucode.kit.account.DaemonReapproval
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.PairingException

/**
 * Pairing with a computer, one step a page. A window of its own stands over open
 * sheets, and only its buttons and the system's Back, which is Cancel, leave it.
 */
@Composable
internal fun ExternalPairingPage(
    pairing: ExternalPairing,
    activity: ComponentActivity,
    isOfficialRelay: (String) -> Boolean,
) {
    val current by pairing.state.collectAsState()
    val reminder by pairing.reminder.collectAsState()
    val request = current ?: reminder ?: return
    val challenge = (request as? ExternalPairing.Working)?.challenge?.collectAsState()?.value

    StepWindow(activity, onBack = { pairing.dismiss(request) }) {
        // Nothing of a step outlives it, so a tap under way cannot land on the next one's button.
        key(request, challenge, LocalLanguageVersion.current) {
            Step(pairing, request, challenge, request === reminder, isOfficialRelay)
        }
    }
}

@Composable
private fun Step(
    pairing: ExternalPairing,
    request: ExternalPairing.State,
    challenge: ExternalPairing.Challenge?,
    reminds: Boolean,
    isOfficialRelay: (String) -> Boolean,
) {
    val dismiss = { pairing.dismiss(request) }
    val cancel = StepAction(YuyuStrings.t("Cancel"), settles = false, run = dismiss)
    val close = StepAction(YuyuStrings.t("Close"), settles = false, run = dismiss)

    @Composable
    fun TargetFacts(prompt: ExternalPairing.Prompt) =
        Facts(prompt.addresses, relayNames(prompt.relayOrigins, isOfficialRelay), listOf(prompt.fingerprint))

    when (request) {
        is ExternalPairing.Lookup -> StepPage(
            reach = Reach.Asking,
            title = YuyuStrings.t("Find a computer with this code?"),
            lead = YuyuStrings.t(
                "The code goes to the Yuyu Code account service to look up the address.\nYou will be asked again before pairing.",
            ),
            primary = StepAction(YuyuStrings.t("Look it up")) { pairing.resolve(request) },
            secondary = cancel,
        ) { ShortCodeBox(request.shortCode) }

        is ExternalPairing.Prompt -> StepPage(
            reach = Reach.Asking,
            title = YuyuStrings.t("Pair with this computer?"),
            lead = onlyYourOwn(),
            primary = StepAction(YuyuStrings.t("Pair")) { pairing.confirm(request) },
            secondary = cancel,
        ) {
            TargetFacts(request)
            Text(
                text = YuyuStrings.t("The pairing window on your computer shows the same fingerprint, so you can compare them."),
                style = YuyuType.facts,
                color = Palette.colors.ink3,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 10.dp),
            )
        }

        is ExternalPairing.Discovery -> StepPage(
            reach = Reach.Asking,
            title = if (request.fingerprints.size > 1) {
                YuyuStrings.tf("Pair with these %lld computers?", request.fingerprints.size)
            } else {
                YuyuStrings.t("Pair with this computer?")
            },
            lead = onlyYourOwn(),
            primary = StepAction(YuyuStrings.t("Pair")) { pairing.confirm(request) },
            secondary = cancel,
        ) { Facts(emptyList(), relayNames(request.relayOrigins, isOfficialRelay), request.fingerprints) }

        is ExternalPairing.Working -> {
            val verification by request.verification.collectAsState()
            val code = verification
            when {
                challenge != null -> StepPage(
                    reach = Reach.Asking,
                    title = YuyuStrings.t("Let this computer sign in again?"),
                    lead = YuyuStrings.t(
                        if (challenge.reason == DaemonReapproval.REVOKED) {
                            "You removed this computer from your account, so you are asked once more."
                        } else {
                            "The last request expired, so you are asked once more."
                        },
                    ) + "\n" + YuyuStrings.t("If you choose Allow, it signs in to your account again."),
                    primary = StepAction(YuyuStrings.t("Allow (pairing)")) { pairing.accept(request, challenge) },
                    secondary = cancel,
                ) { TargetFacts(challenge.prompt) }

                code != null -> StepPage(
                    reach = Reach.Connecting,
                    title = YuyuStrings.t("Compare these 6 digits"),
                    lead = YuyuStrings.t("If your computer shows the same digits, agree there.\nIf not, cancel."),
                    secondary = cancel,
                ) {
                    VerificationCodeBox(code, background = stepBlockColor())
                    Row(
                        modifier = Modifier.padding(top = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        DotMatrix(size = 14.dp, color = Palette.colors.control)
                        Text(
                            text = YuyuStrings.t("Waiting for you to agree on the computer"),
                            style = YuyuType.facts,
                            color = Palette.colors.ink3,
                        )
                    }
                }

                request.resolving -> StepPage(
                    reach = Reach.Connecting,
                    title = YuyuStrings.t("Looking up the address…"),
                    lead = YuyuStrings.t("Once it is found, you will be asked again."),
                    secondary = cancel,
                ) { request.shortCode?.let { ShortCodeBox(it) } }

                else -> StepPage(
                    reach = Reach.Connecting,
                    title = YuyuStrings.t("Connecting…"),
                    lead = YuyuStrings.t(
                        "Once connected, your computer asks whether to add this device.\nKeep the screen on: locking it cancels this pairing.",
                    ),
                    secondary = cancel,
                ) { request.prompt?.let { TargetFacts(it) } }
            }
        }

        is ExternalPairing.Invalid -> StepPage(
            reach = Reach.Cut,
            title = YuyuStrings.t("Not paired"),
            lead = YuyuStrings.t("Not a valid Kettu pairing code"),
            secondary = close,
        )

        is ExternalPairing.Failed -> StepPage(
            reach = Reach.Cut,
            title = YuyuStrings.t(if (reminds) "Check the devices on your computer" else "Not paired"),
            lead = if (reminds) {
                YuyuStrings.t("We couldn’t confirm whether this device still has access. Check the paired devices on your computer.")
            } else {
                failureText(request)
            },
            primary = if (request.canRetry) {
                StepAction(YuyuStrings.t("Try again (pairing)")) { pairing.retry(request) }
            } else {
                null
            },
            secondary = close,
        ) {
            request.prompt?.let { TargetFacts(it) }
            request.shortCode?.let { ShortCodeBox(it) }
        }
    }
}

private fun onlyYourOwn(): String =
    YuyuStrings.t("Pair only with your own computers.\nIf you did not start this, choose Cancel.")

/** Why it failed and what to do about it, by what went wrong. */
private fun failureText(failed: ExternalPairing.Failed): String = when {
    failed.error is PairingException.Unreachable && failed.canRetry -> YuyuStrings.t(
        if (failed.shortCode != null) {
            "Could not reach the account service, so no address was found.\nCheck your network, then try again."
        } else {
            "Could not reach this computer.\nCheck that it is on, then try again."
        },
    )
    else -> describePairingError(failed.error, failed.rollback)
}

/** Ours by what it is, any other by its host, which nothing vouches for. */
private fun relayNames(origins: List<String>, isOfficial: (String) -> Boolean): List<String> = origins.map { origin ->
    if (isOfficial(origin)) YuyuStrings.t("Official relay") else YuyuStrings.tf("Own relay · %@", OwnRelay.name(origin))
}.distinct()

@Composable
private fun ShortCodeBox(code: String) {
    CodeGroupsBox(
        groups = code.split('-'),
        spoken = YuyuStrings.t("Pairing code") + " " + code.filter(Char::isLetterOrDigit).toList().joinToString(" "),
        background = stepBlockColor(),
        fontSize = 30.sp,
    )
}

@Composable
private fun Facts(addresses: List<String>, relays: List<String>, fingerprints: List<String>) {
    val value = YuyuType.body.copy(fontSize = 14.sp, lineHeight = 20.sp)
    val rows = listOf(
        Triple(YuyuIcon.Wifi, "Address", addresses),
        Triple(YuyuIcon.Relay, "Relay", relays),
        Triple(YuyuIcon.Key, "Key fingerprint", fingerprints),
    ).filter { it.third.isNotEmpty() }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(stepBlockColor())
            .padding(horizontal = 16.dp, vertical = 2.dp),
    ) {
        rows.forEachIndexed { index, (icon, label, values) ->
            if (index > 0) HorizontalDivider(thickness = 0.5.dp, color = Palette.colors.line)
            Fact(icon, YuyuStrings.t(label), values, if (icon == YuyuIcon.Relay) value else YuyuType.mono, folds = icon == YuyuIcon.Wifi)
        }
    }
}

/**
 * One fact, its value under its name where both do not fit a line. A long list [folds] to its first
 * line and how many more there are, which opens the rest.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Fact(icon: YuyuIcon, label: String, values: List<String>, style: TextStyle, folds: Boolean) {
    val colors = Palette.colors
    var all by remember { mutableStateOf(false) }
    FlowRow(
        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.padding(end = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            YuyuIconView(icon, size = 18.dp, tint = colors.ink2)
            Text(label, style = YuyuType.body.copy(fontSize = 14.sp, lineHeight = 20.sp), color = colors.ink2)
        }
        Column(horizontalAlignment = Alignment.End) {
            for (value in if (folds && !all) values.take(1) else values) {
                Text(value, style = style, color = colors.ink)
            }
            if (folds && values.size > 1) {
                Text(
                    text = if (all) YuyuStrings.t("Show less") else YuyuStrings.tf("%lld more (addresses)", values.size - 1),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.primaryInk,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { all = !all }
                        .padding(vertical = 6.dp),
                )
            }
        }
    }
}
