package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.deliverableFileDisplayName
import com.anzhiyu.yuyucode.android.ui.common.openDeliverableFile
import com.anzhiyu.yuyucode.android.ui.session.pullRequestLook
import com.anzhiyu.yuyucode.kit.client.issue
import com.anzhiyu.yuyucode.kit.model.GitHubReference
import com.anzhiyu.yuyucode.kit.model.IssueLookup
import com.anzhiyu.yuyucode.kit.model.PullRequest
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry.Deliverable

/** How the page a card stands on opens what a workflow made. */
@Stable
internal class OutputOpener(
    val host: HostModel,
    private val projectPath: String,
    private val projectRoots: List<String>,
    val navigate: (AppRoute) -> Unit,
    private val openUrl: (String) -> Unit,
    val toast: (String) -> Unit,
) {
    fun open(output: Deliverable) = when (output) {
        is Deliverable.Document -> navigate(AppRoute.Artifact(host.id, output.artifactId))
        is Deliverable.PullRequest -> openUrl(output.url)
        is Deliverable.Link -> openUrl(output.url)
        is Deliverable.File -> openDeliverableFile(host.id, projectPath, output.path, navigate, toast, projectRoots)
    }
}

/** One thing a workflow made, in words. */
private class OutputWords(val icon: YuyuIcon, val title: String, val detail: String?, val tint: Color? = null)

private fun PullRequest.State.words(): String? = when (this) {
    PullRequest.State.OPEN -> YuyuStrings.t("Open (state)")
    PullRequest.State.DRAFT -> YuyuStrings.t("Draft")
    PullRequest.State.MERGED -> YuyuStrings.t("Merged")
    PullRequest.State.CLOSED -> YuyuStrings.t("Closed")
    PullRequest.State.OTHER -> null
}

/** [pull] is the pull request behind the link, once its computer has looked it up. */
private fun Deliverable.words(pull: PullRequest?, colors: YuyuColors): OutputWords = when (this) {
    is Deliverable.Document ->
        OutputWords(YuyuIcon.Doc, title, YuyuStrings.tf("Version %lld (workflow)", version))
    is Deliverable.PullRequest -> {
        val place = GitHubReference.fromUrl(url)?.let { "${it.owner}/${it.repo} #${it.number}" } ?: url
        val look = pull?.let { pullRequestLook(it.state, colors) }
        OutputWords(
            look?.first ?: YuyuIcon.Pr, pull?.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Pull request"),
            listOfNotNull(place, pull?.state?.words()).joinToString(" · "), look?.second,
        )
    }
    is Deliverable.File -> {
        val name = deliverableFileDisplayName(path)
        OutputWords(YuyuIcon.File, title.ifBlank { name }, detail?.takeIf { it.isNotBlank() } ?: name.takeIf { title.isNotBlank() && it != title })
    }
    is Deliverable.Link ->
        OutputWords(YuyuIcon.Link, title.ifBlank { url }, detail?.takeIf { it.isNotBlank() } ?: url.takeIf { title.isNotBlank() })
}

/** What a workflow made, a row each on the card's gray ground. A branch is only named. */
@Composable
internal fun WorkflowOutputs(
    outputs: List<Deliverable>,
    branch: String?,
    opener: OutputOpener,
    modifier: Modifier = Modifier,
    raised: Boolean = false,
) {
    val colors = Palette.colors
    val host = opener.host
    val online = rememberOnline(host)
    val pulls = remember(host.id) { mutableStateMapOf<String, PullRequest>() }
    LaunchedEffect(outputs, online) {
        if (!online) return@LaunchedEffect
        for (output in outputs) {
            val url = (output as? Deliverable.PullRequest)?.url ?: continue
            if (url in pulls || GitHubReference.fromUrl(url) == null) continue
            runCatchingActive { host.client.issue(url) }.onSuccess { found ->
                if (found is IssueLookup.Pull) pulls[url] = found.pullRequest
            }
        }
    }
    val rows = outputs.map { it.words((it as? Deliverable.PullRequest)?.url?.let(pulls::get), colors) to it } +
        listOfNotNull(branch?.takeIf { it.isNotBlank() }?.let { OutputWords(YuyuIcon.Branch, it, YuyuStrings.t("Branch")) to null })
    val shape = workflowCardShape(if (raised) 20.dp else 14.dp)
    Column(
        modifier.fillMaxWidth().background(if (raised) colors.card else colors.subtle, shape)
            .then(if (raised) Modifier.border(0.5.dp, colors.line, shape) else Modifier).clip(shape),
    ) {
        rows.forEachIndexed { index, (words, output) ->
            if (index > 0) HorizontalDivider(Modifier.padding(start = 52.dp), thickness = 0.5.dp, color = colors.line)
            OutputRow(words, raised, open = output?.let { { opener.open(it) } })
        }
    }
}

@Composable
private fun OutputRow(words: OutputWords, raised: Boolean, open: (() -> Unit)?) {
    val colors = Palette.colors
    val most = if (largeText()) 3 else 1
    val tile = RoundedCornerShape(9.dp)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 51.dp)
            .then(
                if (open != null) Modifier.clickable(role = Role.Button, onClick = open)
                else Modifier.semantics(mergeDescendants = true) {},
            )
            .padding(start = 10.dp, end = 13.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        Box(
            Modifier.size(31.dp).background(if (raised) colors.subtle else colors.card, tile)
                .then(if (raised) Modifier else Modifier.border(0.5.dp, colors.line, tile)),
            contentAlignment = Alignment.Center,
        ) { YuyuIconView(words.icon, size = 18.dp, tint = words.tint ?: colors.ink2) }
        Column(Modifier.weight(1f)) {
            Text(
                words.title, style = cardText(15.5, 20.0, FontWeight.Medium), color = colors.ink,
                maxLines = most,
                overflow = if (words.icon == YuyuIcon.Branch) TextOverflow.MiddleEllipsis else TextOverflow.Ellipsis,
            )
            if (!words.detail.isNullOrBlank()) {
                Text(
                    words.detail, style = cardText(13.0, 17.0).tabular, color = colors.ink3,
                    maxLines = most, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (open != null) YuyuIconView(YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
    }
}
