package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.WorktreeQuestion
import com.anzhiyu.yuyucode.android.app.isSettled
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.projects.ProjectRpcActions
import com.anzhiyu.yuyucode.kit.client.gitChanges
import com.anzhiyu.yuyucode.kit.client.gitSwitchBranch
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.LooseWorktreeCommits
import com.anzhiyu.yuyucode.kit.model.WorktreeInspection
import com.anzhiyu.yuyucode.kit.model.WorktreeRemoval
import com.anzhiyu.yuyucode.kit.model.WorktreeRemoved
import com.anzhiyu.yuyucode.kit.model.WorktreeSavedCommits
import com.anzhiyu.yuyucode.kit.yuyu.YuyuWorktreeText

/** How many files or commits the question lists before it only counts the rest. */
private const val LISTED = 8

/** Shows the open question about removing a worktree above every page. */
@Composable
fun WorktreeRemovalSheetHost(app: AppModel) {
    val question = app.worktreeQuestions.open.collectAsState().value ?: return
    key(question.id) {
        YuyuProtectedSurface {
            WorktreeRemovalSheet(app = app, question = question)
        }
    }
}

/**
 * The question about removing a worktree: what that would lose, read on its computer first, and
 * the one way to remove it the desktop would offer, with Keep. When the worktree changed since, it
 * shows the new state and asks again. Commits left without a branch are named afterwards, with how
 * to get them back.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorktreeRemovalSheet(app: AppModel, question: WorktreeQuestion) {
    val colors = Palette.colors
    val removal = question.removal
    val state by removal.state.collectAsState()
    val inspected = state.inspected
    val removed = state.removed
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val listHeight = (LocalConfiguration.current.screenHeightDp * 0.5f).dp
    var files by remember { mutableStateOf<List<ChangedFile>?>(null) }
    var stopOthers by remember { mutableStateOf(false) }
    var branchTarget by remember { mutableStateOf<LooseWorktreeCommits?>(null) }
    var newBranchName by remember { mutableStateOf("") }
    var branchError by remember { mutableStateOf<String?>(null) }
    var creatingBranch by remember { mutableStateOf(false) }
    val loose = remember(inspected, question.dropsBranch, question.path) {
        if (inspected != null && !question.dropsBranch) {
            inspected.looseEntries(question.path.orEmpty())
        } else {
            emptyList()
        }
    }

    fun close() = app.worktreeQuestions.close(question)

    LaunchedEffect(question.id) {
        if (removal.state.value.inspected == null && removal.state.value.removed == null) removal.read()
    }
    LaunchedEffect(inspected) {
        stopOthers = false
        files = null
        if (inspected != null) files = changedFiles(question, inspected)
    }
    // Goes away when the delivery was settled elsewhere, or its session went back to work. Why the
    // computer refused stays to be read.
    question.delivery?.let { work ->
        val host by work.host.state.collectAsState()
        val request = host.botRequests.firstOrNull { it.id == work.requestId }
        val delivery = request?.delivery
        val settled = delivery?.isSettled == true
        val workActive = request?.status?.isTerminal == false
        val passed = delivery?.isPassed == true && (workActive || !delivery.canActAfterChat)
        LaunchedEffect(settled, passed) {
            val now = removal.state.value
            val over = settled || (passed && now.failure == null)
            if (over && !now.removing && now.removed == null) close()
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!state.removing && !creatingBranch) close() },
        sheetState = sheetState,
        containerColor = colors.raised,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = removed?.text ?: question.title,
                style = YuyuType.navTitle,
                color = colors.ink,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
            if (removed == null) WorktreePlace(question)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = listHeight)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (removed != null) {
                    Outcome(removed)
                } else {
                    Facts(
                        question = question,
                        state = state,
                        files = files,
                        loose = loose,
                        stopOthers = stopOthers,
                        onStopOthers = { stopOthers = it },
                    )
                }
            }
            // Nothing goes while the drive is away.
            val note = if (inspected?.isUnreachable == true) {
                YuyuStrings.t("The worktree is kept.").takeIf { question.dropsBranch }
            } else {
                question.note
            }
            if (removed == null && note != null) {
                Text(text = note, style = YuyuType.facts, color = colors.ink3)
            }
            Answers(
                app = app,
                question = question,
                state = state,
                loose = loose,
                creatingBranch = creatingBranch,
                ready = inspected != null && (inspected.others.isEmpty() || stopOthers),
                onNewBranch = { target ->
                    branchTarget = target
                    newBranchName = ""
                    branchError = null
                },
                onClose = { close() },
            )
        }
    }

    val target = branchTarget
    if (target != null) {
        val candidate = newBranchName.trim()
        AlertDialog(
            onDismissRequest = {
                if (!creatingBranch) {
                    branchTarget = null
                    branchError = null
                }
            },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("New branch"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    target.repoName?.takeIf { it.isNotEmpty() }?.let { repo ->
                        Text(
                            text = repo,
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = colors.ink3,
                        )
                    }
                    Text(
                        text = YuyuStrings.tf(
                            "Starts from %@ and switches to it; uncommitted changes come along.",
                            target.shortHead,
                        ),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    YuyuDialogTextField(
                        value = newBranchName,
                        onValueChange = {
                            newBranchName = it
                            branchError = null
                        },
                        placeholder = YuyuStrings.t("Name"),
                        singleLine = true,
                        enabled = !creatingBranch,
                    )
                    val createError = branchError
                    if (createError != null) {
                        Text(
                            text = createError,
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = candidate.isNotEmpty() && !creatingBranch,
                    onClick = {
                        creatingBranch = true
                        branchError = null
                        scope.launch {
                            try {
                                val error = removal.createBranch {
                                    question.host.client.gitSwitchBranch(target.path, candidate, create = true)
                                }
                                if (error == null) {
                                    branchTarget = null
                                    newBranchName = ""
                                    branchError = null
                                } else {
                                    branchError = error.message?.takeIf { it.isNotBlank() }
                                        ?: YuyuStrings.t("Couldn't do that")
                                }
                            } finally {
                                creatingBranch = false
                            }
                        }
                    },
                ) {
                    Text(
                        YuyuStrings.t("Create branch"),
                        color = if (candidate.isNotEmpty() && !creatingBranch) colors.control else colors.disabled,
                    )
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !creatingBranch,
                    onClick = {
                        branchTarget = null
                        branchError = null
                    },
                ) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

/** The folder and its branch. */
@Composable
private fun WorktreePlace(question: WorktreeQuestion) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        listOf(YuyuIcon.Folder to question.path, YuyuIcon.Branch to question.branch).forEach { (icon, text) ->
            if (text.isNullOrBlank()) return@forEach
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                YuyuIconView(icon = icon, size = 14.dp, tint = colors.ink3)
                Text(
                    text = text,
                    style = YuyuType.code.copy(fontSize = 12.sp),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// What it holds
// ---------------------------------------------------------------------------

@Composable
private fun Facts(
    question: WorktreeQuestion,
    state: WorktreeRemoval.State,
    files: List<ChangedFile>?,
    loose: List<LooseWorktreeCommits>,
    stopOthers: Boolean,
    onStopOthers: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    val inspected = state.inspected
    val unread = state.unread
    if (unread != null) {
        Fact(YuyuIcon.Alert, colors.dangerStrong, YuyuStrings.tf("Couldn't check the worktree: %@", unread.message.orEmpty()))
        return
    }
    if (inspected == null) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            DotMatrix(size = 12.dp, color = colors.ink3, animated = true)
            Text(YuyuStrings.t("Checking the worktree…"), style = YuyuType.body, color = colors.ink3)
        }
        return
    }
    // A delivery's computer says itself why it refused: the session may be back at work.
    val refusal = state.failure?.message?.takeIf { it.isNotBlank() && (question.delivery != null || !state.changed) }
    if (state.changed && refusal == null) {
        Fact(YuyuIcon.Alert, colors.warning, YuyuStrings.t("The worktree changed since you looked."))
    }
    if (inspected.others.isNotEmpty()) {
        Others(inspected.others.size, stopOthers, onStopOthers, question.removable && loose.isEmpty())
    }
    when {
        // Nothing is removed while the drive is away, so nothing is lost either.
        inspected.isUnreachable ->
            Fact(YuyuIcon.Alert, colors.warning, YuyuStrings.t("Could not be checked. Its drive may not be connected."))
        inspected.isAtStake -> AtStake(question, inspected, files, loose)
        question.dropsBranch ->
            Fact(YuyuIcon.CheckCircle, colors.ok, YuyuStrings.t("Holds nothing that is saved nowhere else"))
        inspected.choice == WorktreeInspection.Choice.BRANCH ->
            Fact(YuyuIcon.CheckCircle, colors.ok, YuyuStrings.tf("Its changes are already in %@.", question.base.orEmpty()))
        inspected.branchExists -> Fact(
            YuyuIcon.Branch,
            colors.ink3,
            YuyuStrings.tf("Its changes aren't in %@ yet, so the branch is kept.", question.base.orEmpty()),
        )
    }
    if (state.failure != null && (refusal != null || !state.changed)) {
        Fact(YuyuIcon.Alert, colors.dangerStrong, refusal ?: YuyuStrings.t("Failed to remove worktree"))
    }
}

@Composable
private fun Others(count: Int, stop: Boolean, onStop: (Boolean) -> Unit, removable: Boolean) {
    val colors = Palette.colors
    Fact(
        YuyuIcon.Users,
        colors.ink3,
        if (count == 1) {
            YuyuStrings.t("Another session still works in it.")
        } else {
            YuyuStrings.tf("%lld other sessions still work in it.", count)
        },
    )
    if (!removable) return
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .kettuSwitchRow(checked = stop, onCheckedChange = onStop)
            .padding(start = 28.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = YuyuStrings.t(
                if (count == 1) "Stop it and remove the worktree anyway" else "Stop them and remove the worktree anyway",
            ),
            style = YuyuType.facts,
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
        YuyuSwitch(checked = stop, onCheckedChange = onStop, decorative = true)
    }
}

@Composable
private fun AtStake(
    question: WorktreeQuestion,
    inspected: WorktreeInspection,
    files: List<ChangedFile>?,
    loose: List<LooseWorktreeCommits>,
) {
    val colors = Palette.colors
    val commits = remember(inspected, question.dropsBranch, loose) {
        inspected.commitsAfterRemoval(
            droppingBranch = question.dropsBranch,
            blocksLoose = loose.isNotEmpty(),
        )
    }
    if (inspected.uncommitted > 0) {
        val lost = YuyuStrings.tf("%lld uncommitted files", inspected.uncommitted)
        Fact(YuyuIcon.Alert, colors.dangerStrong, strong("%@ will be lost.", lost))
        if (!files.isNullOrEmpty()) {
            Column(modifier = Modifier.padding(start = 28.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                files.take(LISTED).forEach { file ->
                    Text(
                        text = file.path,
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.StartEllipsis,
                    )
                }
                More(files.size - LISTED)
            }
        }
    }
    if (loose.isNotEmpty()) {
        val chinese = YuyuStrings.isChinese()
        loose.forEach { entry ->
            Fact(
                icon = YuyuIcon.Alert,
                tint = colors.dangerStrong,
                text = YuyuWorktreeText.looseLine(chinese, entry),
            )
        }
    }
    if (commits.lost > 0) {
        Fact(YuyuIcon.Alert, colors.dangerStrong, strong("%@ will be on no branch any more:", counted(commits.lost)))
        Column(modifier = Modifier.padding(start = 28.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val newest = commits.lostNewest.take(LISTED)
            newest.forEach { commit ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = commit.oid.take(7),
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink3,
                        modifier = Modifier.alignByBaseline(),
                    )
                    Text(
                        text = commit.subject,
                        style = YuyuType.facts,
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.alignByBaseline(),
                    )
                }
            }
            More(commits.lost - newest.size)
            Text(
                text = YuyuStrings.tf(
                    "They stay in the repository under %@ for %lld days, so you can get them back.",
                    WorktreeSavedCommits.REFS,
                    WorktreeSavedCommits.DAYS,
                ),
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }
    }
    if (commits.onBranch > 0) {
        Fact(
            YuyuIcon.Upload,
            colors.ink2,
            strong(
                if (commits.onBranch == 1) {
                    "%@ isn't pushed. It stays on the branch, which is kept."
                } else {
                    "%@ aren't pushed. They stay on the branch, which is kept."
                },
                counted(commits.onBranch),
            ),
        )
    }
    commits.elsewhere.forEach { kept ->
        Fact(
            YuyuIcon.Upload,
            colors.ink2,
            strong(
                if (kept.count == 1) {
                    "%@ isn't pushed. It stays on the branch %@."
                } else {
                    "%@ aren't pushed. They stay on the branch %@."
                },
                counted(kept.count),
                kept.branch,
            ),
        )
    }
    if (commits.unknown) {
        Fact(
            YuyuIcon.Alert,
            colors.dangerStrong,
            YuyuStrings.t("Part of it could not be read, so there may be more in it than this."),
        )
    }
}

private fun counted(commits: Int): String =
    YuyuStrings.tf("%lld commits", commits)

/** [template] filled in, with [subject] set in bold. */
@Composable
private fun strong(template: String, subject: String, vararg rest: Any?): AnnotatedString {
    val text = YuyuStrings.tf(template, subject, *rest)
    val at = text.indexOf(subject)
    return buildAnnotatedString {
        append(text)
        if (at >= 0) addStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = Palette.colors.ink), at, at + subject.length)
    }
}

@Composable
private fun More(count: Int) {
    if (count > 0) Text(YuyuStrings.tf("and %lld more", count), style = YuyuType.tag, color = Palette.colors.ink3)
}

@Composable
private fun Fact(icon: YuyuIcon, tint: Color, text: String) = Fact(icon, tint, AnnotatedString(text))

@Composable
private fun Fact(icon: YuyuIcon, tint: Color, text: AnnotatedString) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        YuyuIconView(icon = icon, size = 18.dp, tint = tint, modifier = Modifier.padding(top = 1.dp))
        Text(text = text, style = YuyuType.body, color = Palette.colors.ink2, modifier = Modifier.weight(1f))
    }
}

private suspend fun changedFiles(question: WorktreeQuestion, inspected: WorktreeInspection): List<ChangedFile>? {
    if (inspected.uncommitted == 0 || !inspected.exists) return null
    val client = question.host.client
    val repositories = inspected.repositories
    if (!repositories.isNullOrEmpty()) {
        return repositories.filter { it.uncommitted > 0 }
            .flatMap { runCatching { client.gitChanges(it.path) }.getOrDefault(emptyList()) }
    }
    val path = question.path ?: return null
    return runCatching { client.gitChanges(path) }.getOrNull()
}

// ---------------------------------------------------------------------------
// What it left, and the answer
// ---------------------------------------------------------------------------

@Composable
private fun Outcome(removed: WorktreeRemoved) {
    val colors = Palette.colors
    removed.kept.forEach { Fact(YuyuIcon.Folder, colors.ink3, it) }
    if (removed.saved.isEmpty()) return
    Fact(
        YuyuIcon.Clock,
        colors.ink3,
        strong("%@ can be restored for %lld days", counted(removed.saved.sumOf { it.count }), WorktreeSavedCommits.DAYS),
    )
    removed.saved.forEach { saved ->
        val (copied, copy) = rememberCopy(saved.ref)
        val label = YuyuStrings.tf("Copy %@", saved.ref)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(colors.subtle)
                .clickable(onClick = copy)
                .semantics { contentDescription = label }
                .padding(horizontal = 14.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = saved.ref,
                style = YuyuType.code.copy(fontSize = 12.5.sp),
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            YuyuIconView(
                icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                size = 16.dp,
                tint = if (copied) colors.ok else colors.ink3,
            )
        }
    }
}

/** Whether [text] was just copied, and what copies it. */
@Composable
private fun rememberCopy(text: String): Pair<Boolean, () -> Unit> {
    val clipboard = LocalClipboardManager.current
    var copies by remember(text) { mutableStateOf(0) }
    var copied by remember(text) { mutableStateOf(false) }
    LaunchedEffect(copies) {
        if (copies > 0) {
            delay(1800)
            copied = false
        }
    }
    return copied to {
        clipboard.setText(AnnotatedString(text))
        copied = true
        copies++
    }
}

@Composable
private fun Answers(
    app: AppModel,
    question: WorktreeQuestion,
    state: WorktreeRemoval.State,
    loose: List<LooseWorktreeCommits>,
    creatingBranch: Boolean,
    ready: Boolean,
    onNewBranch: (LooseWorktreeCommits) -> Unit,
    onClose: () -> Unit,
) {
    val removal = question.removal
    val inspected = state.inspected
    val removed = state.removed
    val fill = Modifier.fillMaxWidth()
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (removed != null) {
            if (removed.saved.isNotEmpty()) {
                val (copied, copy) = rememberCopy(ProjectRpcActions.restoreCommand(removed.saved))
                YuyuButton(
                    text = YuyuStrings.t(if (copied) "Copied" else "Copy restore command"),
                    onClick = copy,
                    style = YuyuButtonStyle.Subtle,
                    modifier = fill,
                )
            }
            YuyuButton(text = YuyuStrings.t("Done"), onClick = onClose, modifier = fill)
            return@Column
        }
        if (state.unread != null || inspected?.isUnreachable == true) {
            YuyuButton(
                text = YuyuStrings.t("Check again"),
                onClick = { app.launchPersistentAction { removal.read() } },
                enabled = !state.removing && !creatingBranch,
                modifier = fill,
            )
        }
        // A discard ends the work also while its worktree has to stay.
        if (question.removable && inspected != null && (!inspected.isUnreachable || question.dropsBranch)) {
            val firstLoose = loose.firstOrNull()
            if (firstLoose != null) {
                YuyuButton(
                    text = YuyuWorktreeText.newBranchAction(YuyuStrings.isChinese()),
                    onClick = { onNewBranch(firstLoose) },
                    style = YuyuButtonStyle.Primary,
                    icon = YuyuIcon.Plus,
                    enabled = !creatingBranch && !state.removing && firstLoose.path.isNotBlank(),
                    loading = creatingBranch,
                    modifier = fill,
                )
            } else {
                val canDelete = inspected.canRemove(
                    worktreeCanRemove = question.removable,
                    removing = state.removing || creatingBranch,
                    droppingBranch = question.dropsBranch,
                )
                YuyuButton(
                    text = question.confirm ?: YuyuStrings.t(
                        when (inspected.choice) {
                            WorktreeInspection.Choice.BRANCH -> "Delete worktree and branch"
                            WorktreeInspection.Choice.WORKTREE -> "Delete worktree only"
                            WorktreeInspection.Choice.AT_STAKE -> "Delete worktree"
                        },
                    ),
                    onClick = {
                        if (!canDelete) return@YuyuButton
                        // Goes on when the sheet closes, so the page always hears what it did.
                        app.launchPersistentAction {
                            removal.answer(inspected)
                            val done = removal.state.value.removed ?: return@launchPersistentAction
                            // What it left to say stays in the sheet; the rest the page says.
                            val more = done.kept.isNotEmpty() || done.saved.isNotEmpty()
                            if (!more) app.worktreeQuestions.close(question)
                            question.done(done.text.takeIf { !more })
                        }
                    },
                    style = YuyuButtonStyle.Danger,
                    enabled = ready && canDelete,
                    loading = state.removing,
                    modifier = fill,
                )
            }
        }
        YuyuButton(
            text = YuyuStrings.t(if (question.removable) "Keep" else "Done"),
            onClick = onClose,
            style = YuyuButtonStyle.Subtle,
            enabled = !state.removing && !creatingBranch,
            modifier = fill,
        )
    }
}
