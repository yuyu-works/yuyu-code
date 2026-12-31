package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.remote.PairingsReadout

/** How long a file that is out of reach is left alone. */
private const val REREAD_MS = 5_000L

/** Shown where the paired computers are listed while their file needs attention. */
@Composable
fun DamagedPairingsCard(store: KnownHostStore, modifier: Modifier = Modifier) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val readout by store.readout.collectAsState()
    if (readout.bindingPending) {
        val scope = rememberCoroutineScope()
        LaunchedEffect(store) {
            do {
                delay(REREAD_MS)
            } while (!withContext(Dispatchers.IO) { store.retryPendingBindings() })
        }
        PairingsCard(
            title = pairingNotStoredWords(),
            lines = emptyList(),
            action = YuyuStrings.t("Try again"),
            onAction = { scope.launch(Dispatchers.IO) { store.retryPendingBindings() } },
            modifier = modifier,
        )
    }
    when {
        !readout.opened -> ClosedListCard(readout, store, modifier)
        readout.damaged > 0 -> DamagedEntriesCard(readout.damaged, discard = store::discardDamaged, modifier = modifier)
    }
}

/** Nothing of the file could be read: it is out of reach for now, or damaged as a whole. */
@Composable
private fun ClosedListCard(readout: PairingsReadout, store: KnownHostStore, modifier: Modifier) {
    var triedAgain by rememberSaveable { mutableStateOf(false) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }
    if (!readout.fileDamaged) {
        LaunchedEffect(store) {
            do {
                delay(REREAD_MS)
            } while (!withContext(Dispatchers.IO) { store.open() })
        }
    }
    PairingsCard(
        title = YuyuStrings.t("The list of paired computers can't be opened"),
        lines = listOfNotNull(
            when {
                !readout.fileDamaged ->
                    YuyuStrings.t("This device doesn't give it out right now. Kettu tries again by itself. The file was not changed.")
                readout.copy != null ->
                    YuyuStrings.t("The file is damaged. Kettu did not change it and saved a copy on this device.")
                else -> YuyuStrings.t("The file is damaged. Kettu did not change it.")
            },
            readout.copyProblem?.let {
                YuyuStrings.tf("You can start over once there is a copy of it. Saving the copy did not work: %@", it)
            },
            problem?.let { YuyuStrings.tf("The list was not cleared: %@", it) },
            YuyuStrings.t("Tried again just now, without success.").takeIf { triedAgain },
        ),
        action = YuyuStrings.t("Try again"),
        onAction = { triedAgain = !store.open() },
        modifier = modifier,
        secondAction = YuyuStrings.t("Start over…").takeIf { readout.canStartOver },
        onSecondAction = { confirming = true },
    )
    if (confirming && readout.canStartOver) {
        ConfirmDialog(
            title = YuyuStrings.t("Start over with an empty list?"),
            text = YuyuStrings.t(
                "This clears the list of computers on this device. You have to pair every computer again. The copy of the damaged file is kept.",
            ),
            confirm = YuyuStrings.t("Clear the list"),
            onConfirm = {
                problem = runCatching(store::startOver).exceptionOrNull()?.let { it.localizedMessage ?: it.toString() }
            },
            onClose = { confirming = false },
        )
    }
}

/** Some computers are missing from the list, the others are there. */
@Composable
private fun DamagedEntriesCard(count: Int, discard: () -> Unit, modifier: Modifier) {
    var confirming by rememberSaveable { mutableStateOf(false) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }
    PairingsCard(
        title = YuyuStrings.tf("%lld computers have to be paired again", count),
        lines = listOfNotNull(
            YuyuStrings.t("Damaged entries stay on this device until you pair again or remove them."),
            problem?.let { YuyuStrings.tf("Nothing was removed: %@", it) },
        ),
        action = YuyuStrings.t("Remove…"),
        onAction = { confirming = true },
        modifier = modifier,
    )
    if (confirming) {
        ConfirmDialog(
            title = YuyuStrings.t("Remove the damaged entries?"),
            text = YuyuStrings.t("The computers that are listed stay. To use a removed one, pair it as a new computer."),
            confirm = YuyuStrings.t("Remove"),
            onConfirm = {
                problem = runCatching(discard).exceptionOrNull()?.let { it.localizedMessage ?: it.toString() }
            },
            onClose = { confirming = false },
        )
    }
}

@Composable
private fun ConfirmDialog(title: String, text: String, confirm: String, onConfirm: () -> Unit, onClose: () -> Unit) {
    val colors = Palette.colors
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = colors.card,
        title = { Text(title, style = YuyuType.navTitle, color = colors.ink) },
        text = { Text(text, style = YuyuType.facts, color = colors.ink2) },
        dismissButton = {
            TextButton(onClick = onClose) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    onClose()
                    onConfirm()
                },
            ) { Text(confirm, color = colors.dangerStrong) }
        },
    )
}

@Composable
private fun PairingsCard(
    title: String,
    lines: List<String>,
    action: String,
    onAction: () -> Unit,
    modifier: Modifier,
    secondAction: String? = null,
    onSecondAction: () -> Unit = {},
) {
    val colors = Palette.colors
    YuyuCard(modifier = modifier.fillMaxWidth(), backgroundColor = colors.warningTint, borderColor = colors.warning.copy(alpha = 0.25f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            YuyuIconView(icon = YuyuIcon.AlertCircle, size = 18.dp, tint = colors.warning)
            Text(title, style = YuyuType.rowTitle, color = colors.ink, modifier = Modifier.padding(start = 8.dp))
        }
        for (line in lines) {
            Text(line, style = YuyuType.facts, color = colors.ink2, modifier = Modifier.padding(top = 6.dp))
        }
        Spacer(Modifier.height(10.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            YuyuButton(text = action, onClick = onAction, style = YuyuButtonStyle.Subtle, compact = true)
            if (secondAction != null) {
                YuyuButton(text = secondAction, onClick = onSecondAction, style = YuyuButtonStyle.Subtle, compact = true)
            }
        }
    }
}

/** Why a pairing did not work when it could not be stored. */
internal fun pairingNotStoredWords(): String =
    YuyuStrings.t("The pairing could not be stored on this device. Computers says more if its list can't be opened.")
