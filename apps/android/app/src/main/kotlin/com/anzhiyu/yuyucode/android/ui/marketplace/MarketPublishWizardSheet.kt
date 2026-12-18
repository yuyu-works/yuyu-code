package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.HostFolderBrowserSheet
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.checkFolder
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.plugins
import com.anzhiyu.yuyucode.kit.client.publishFolder
import com.anzhiyu.yuyucode.kit.client.setPublisher
import com.anzhiyu.yuyucode.kit.model.ListingVisibility
import com.anzhiyu.yuyucode.kit.model.MarketAccount
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.PublishPlan
import com.anzhiyu.yuyucode.kit.model.PublishResult

// ============================================================================
// MarketPublishWizardSheet: 3-step Publish bottom sheet (1 Choose > 2 Check > 3 Done)
// ============================================================================

private enum class PublishStep { Choose, Check, Done }

private data class LocalPublishCandidate(
    val title: String,
    val kindLabel: String,
    val path: String,
    val icon: YuyuIcon,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MarketPublishWizardSheet(
    app: AppModel,
    host: HostModel,
    hostName: String,
    account: MarketAccount?,
    existingHandle: String?,
    initialPath: String? = null,
    draftId: String? = null,
    onPublished: (PublishResult) -> Unit,
    onViewListing: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var step by remember { mutableStateOf(PublishStep.Choose) }
    var pathDraft by remember(initialPath) { mutableStateOf(initialPath.orEmpty()) }
    var plan by remember { mutableStateOf<PublishPlan?>(null) }
    var visibility by remember { mutableStateOf(ListingVisibility.EVERYONE) }
    var notesDraft by remember { mutableStateOf("") }
    var handleDraft by remember(existingHandle, account) {
        mutableStateOf(existingHandle?.takeIf { it.isNotBlank() } ?: suggestDefaultHandle(account))
    }
    var result by remember { mutableStateOf<PublishResult?>(null) }
    var candidates by remember(host.id) { mutableStateOf<List<LocalPublishCandidate>>(emptyList()) }
    var showFolderBrowser by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    suspend fun runCheck(targetPath: String) {
        val trimmed = targetPath.trim()
        if (trimmed.isEmpty()) return
        busy = true
        error = null
        runCatching {
            val checked = host.client.checkFolder(trimmed, draftId)
            plan = checked
            checked.ask?.let { ask ->
                visibility = when (ask.visibility) {
                    com.anzhiyu.yuyucode.kit.model.MarketPublishEntry.Visibility.ONLY_ME -> ListingVisibility.ONLY_ME
                    com.anzhiyu.yuyucode.kit.model.MarketPublishEntry.Visibility.UNLISTED -> ListingVisibility.UNLISTED
                    com.anzhiyu.yuyucode.kit.model.MarketPublishEntry.Visibility.EVERYONE -> ListingVisibility.EVERYONE
                }
                notesDraft = ask.notes.orEmpty()
                if (existingHandle.isNullOrBlank() && !ask.suggestedPublisher.isNullOrBlank()) {
                    handleDraft = ask.suggestedPublisher!!
                }
            }
            step = PublishStep.Check
        }.onFailure { err ->
            error = err.message ?: YuyuStrings.t("Could not check folder")
        }
        busy = false
    }

    // Load local publishable candidates and auto-check when an initial path was supplied.
    LaunchedEffect(host.id, initialPath) {
        val localList = mutableListOf<LocalPublishCandidate>()
        runCatching { host.client.marketplace() }.getOrNull()?.skills?.forEach { sk ->
            if (sk.source == "local" && sk.origin.isNotBlank()) {
                localList += LocalPublishCandidate(
                    title = sk.name,
                    kindLabel = YuyuStrings.t("Skill"),
                    path = sk.origin,
                    icon = YuyuIcon.Sparkles,
                )
            }
        }
        runCatching { host.client.plugins() }.getOrNull()?.forEach { pl ->
            val localPath = (pl.source as? PluginSource.Local)?.path
            if (!localPath.isNullOrBlank()) {
                localList += LocalPublishCandidate(
                    title = pl.contents.title.ifBlank { pl.contents.name },
                    kindLabel = YuyuStrings.t("Plugin"),
                    path = localPath,
                    icon = YuyuIcon.Puzzle,
                )
            }
        }
        candidates = localList.distinctBy { it.path }

        if (!initialPath.isNullOrBlank()) {
            runCheck(initialPath)
        }
    }

    val headerTitle = when (plan?.ask?.item?.kind) {
        "workflow" -> YuyuStrings.t("Publish a workflow")
        "skill" -> YuyuStrings.t("Publish a skill")
        "plugin", "agent-plugin" -> YuyuStrings.t("Publish a plugin")
        "mcp-server" -> YuyuStrings.t("Publish an MCP server")
        else -> YuyuStrings.t("Publish")
    }

    ModalBottomSheet(
        onDismissRequest = { if (!busy) onDismiss() },
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(
                title = headerTitle,
                subtitleContent = {
                    PublishStepBreadcrumb(current = step)
                },
                onClose = { if (!busy) onDismiss() },
            )

            if (!error.isNullOrBlank()) {
                MarketBanner(text = error!!, tone = "danger")
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                when (step) {
                    PublishStep.Choose -> {
                        if (candidates.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketSectionHeader(title = YuyuStrings.tf("On %@", hostName))
                                MarketGroupedCard {
                                    candidates.forEachIndexed { idx, cand ->
                                        if (idx > 0) MarketCardDivider()
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable(enabled = !busy) {
                                                    pathDraft = cand.path
                                                    scope.launch { runCheck(cand.path) }
                                                }
                                                .padding(horizontal = 14.dp, vertical = 12.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                                        ) {
                                            MarketIconTile(
                                                title = cand.title,
                                                fallbackIcon = cand.icon,
                                                size = 40.dp,
                                                cornerRadius = 10.dp,
                                            )
                                            Column(
                                                modifier = Modifier.weight(1f),
                                                verticalArrangement = Arrangement.spacedBy(2.dp),
                                            ) {
                                                Text(
                                                    text = cand.title,
                                                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                                                    color = colors.ink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                Text(
                                                    text = "${cand.kindLabel} · ${shortenPublishPath(cand.path)}",
                                                    style = YuyuType.facts,
                                                    color = colors.ink3,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.ink3)
                                        }
                                    }
                                }
                            }
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            MarketSectionHeader(title = YuyuStrings.tf("Folder on %@", hostName))
                            MarketTextField(
                                value = pathDraft,
                                onValueChange = {
                                    pathDraft = it
                                    error = null
                                },
                                placeholder = "/path/to/skill-or-plugin-folder",
                                mono = true,
                            )
                            MarketTonalSmallButton(
                                text = YuyuStrings.t("Browse folder"),
                                enabled = !busy,
                                onClick = { showFolderBrowser = true },
                            )
                        }
                    }

                    PublishStep.Check -> {
                        val currentPlan = plan
                        val ask = currentPlan?.ask
                        val problems = currentPlan?.problems.orEmpty()

                        if (ask != null) {
                            val kindIcon = when (ask.item.kind) {
                                "workflow" -> YuyuIcon.Workflow
                                "skill" -> YuyuIcon.Sparkles
                                "mcp-server" -> YuyuIcon.Mcp
                                else -> YuyuIcon.Puzzle
                            }
                            // Summary card
                            MarketGroupedCard {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    MarketIconTile(
                                        title = ask.item.name,
                                        fallbackIcon = kindIcon,
                                        size = 44.dp,
                                        cornerRadius = 11.dp,
                                    )
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = ask.item.name,
                                            style = YuyuType.rowTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val pathLine = YuyuStrings.tf(
                                            "On %@ · %@",
                                            hostName,
                                            shortenPublishPath(ask.folder.ifBlank { pathDraft }),
                                        )
                                        Text(
                                            text = pathLine,
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }

                            // Description card (read-only from manifest, plus optional release notes)
                            if (ask.item.description.isNotBlank()) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    MarketSectionHeader(title = YuyuStrings.t("What it does, in one line"))
                                    MarketGroupedCard {
                                        Box(modifier = Modifier.padding(14.dp)) {
                                            Text(
                                                text = ask.item.description,
                                                style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
                                                color = colors.ink,
                                            )
                                        }
                                    }
                                }
                            }

                            // Optional version notes when updating or publishing
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketSectionHeader(title = YuyuStrings.t("Version notes (optional)"))
                                MarketTextField(
                                    value = notesDraft,
                                    onValueChange = { notesDraft = it },
                                    placeholder = YuyuStrings.t("What changed in this version?"),
                                )
                            }

                            // First-time handle input if publisher has not claimed a handle yet
                            if (existingHandle.isNullOrBlank()) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    MarketSectionHeader(title = YuyuStrings.t("Your publisher handle"))
                                    MarketTextField(
                                        value = handleDraft,
                                        onValueChange = { handleDraft = it },
                                        placeholder = "your-handle",
                                        mono = true,
                                    )
                                }
                            }

                            // Who can find it (RadioButton leading)
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketSectionHeader(title = YuyuStrings.t("Who can find it"))
                                MarketGroupedCard {
                                    MarketRadioRow(
                                        selected = visibility == ListingVisibility.EVERYONE,
                                        title = YuyuStrings.t("Everyone"),
                                        subtitle = YuyuStrings.t("Listed in Discover after a quick review"),
                                        onClick = { visibility = ListingVisibility.EVERYONE },
                                    )
                                    MarketCardDivider()
                                    MarketRadioRow(
                                        selected = visibility == ListingVisibility.ONLY_ME,
                                        title = YuyuStrings.t("Only you"),
                                        subtitle = YuyuStrings.t("Not listed; syncs to your other computers"),
                                        onClick = { visibility = ListingVisibility.ONLY_ME },
                                    )
                                    MarketCardDivider()
                                    MarketRadioRow(
                                        selected = visibility == ListingVisibility.UNLISTED,
                                        title = YuyuStrings.t("Unlisted"),
                                        subtitle = YuyuStrings.t("Only people with the link can find and install it"),
                                        onClick = { visibility = ListingVisibility.UNLISTED },
                                    )
                                }
                            }
                        }

                        // Checks card (real pre-flight checks & problems)
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            MarketSectionHeader(title = YuyuStrings.t("Checks"))
                            MarketGroupedCard {
                                var idx = 0
                                if (ask != null) {
                                    idx++
                                    PublishCheckRow(
                                        ok = true,
                                        text = YuyuStrings.tf(
                                            "Package checked · %lld files (%@)",
                                            ask.files.size,
                                            formatMarketBytes(ask.bytes),
                                        ),
                                    )
                                }
                                if (problems.isEmpty() && ask != null) {
                                    if (idx++ > 0) MarketCardDivider()
                                    PublishCheckRow(
                                        ok = true,
                                        text = YuyuStrings.t("Ready to publish — no blocking issues found"),
                                    )
                                }
                                problems.forEach { prob ->
                                    if (idx++ > 0) MarketCardDivider()
                                    val msg = listOfNotNull(prob.path?.takeIf { it.isNotBlank() }, prob.message)
                                        .joinToString(": ")
                                    SelectionContainer {
                                        PublishCheckRow(ok = false, text = msg)
                                    }
                                }
                            }
                        }

                        if (visibility == ListingVisibility.EVERYONE) {
                            Text(
                                text = YuyuStrings.t("Usually reviewed within a day. You'll see the result on your page."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }

                    PublishStep.Done -> {
                        val res = result
                        val heldVer = res?.held
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(56.dp)
                                    .clip(CircleShape)
                                    .background(colors.successTint),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 26.dp, tint = colors.success)
                            }
                            Text(
                                text = if (heldVer != null) {
                                    YuyuStrings.t("Submitted for review")
                                } else {
                                    YuyuStrings.tf("%@ is live", res?.listing?.name ?: YuyuStrings.t("Listing"))
                                },
                                style = YuyuType.navTitle.copy(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                                textAlign = TextAlign.Center,
                            )
                            Text(
                                text = if (heldVer != null) {
                                    YuyuStrings.tf(
                                        "Version %@ is waiting for Kettu review. Usually reviewed within a day.",
                                        heldVer,
                                    )
                                } else {
                                    YuyuStrings.t("Your listing is published and synced to your Marketplace page.")
                                },
                                style = YuyuType.facts,
                                color = colors.ink3,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
            }

            // Primary bottom action bar
            when (step) {
                PublishStep.Choose -> {
                    MarketPillButton(
                        text = YuyuStrings.t("Check folder"),
                        variant = MarketPillButtonVariant.Primary,
                        loading = busy,
                        enabled = !busy && pathDraft.trim().isNotEmpty(),
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { scope.launch { runCheck(pathDraft) } },
                    )
                }
                PublishStep.Check -> {
                    val currentPlan = plan
                    val canPublish = currentPlan?.ask != null &&
                        currentPlan.problems.isEmpty() &&
                        (!existingHandle.isNullOrBlank() || handleDraft.trim().length >= 2)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (initialPath.isNullOrBlank()) {
                            MarketPillButton(
                                text = YuyuStrings.t("Back"),
                                variant = MarketPillButtonVariant.Plain,
                                enabled = !busy,
                                onClick = { step = PublishStep.Choose },
                            )
                        }
                        MarketPillButton(
                            text = YuyuStrings.t("Publish"),
                            variant = MarketPillButtonVariant.Primary,
                            loading = busy,
                            enabled = !busy && canPublish,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                busy = true
                                error = null
                                scope.launch {
                                    runCatching {
                                        val handleToUse = existingHandle?.takeIf { it.isNotBlank() }
                                            ?: handleDraft.trim().takeIf { it.length >= 2 }
                                        if (existingHandle.isNullOrBlank() && handleToUse != null) {
                                            host.client.setPublisher(handleToUse)
                                        }
                                        val publishedRes = host.client.publishFolder(
                                            path = currentPlan?.ask?.folder?.ifBlank { pathDraft.trim() } ?: pathDraft.trim(),
                                            draftId = draftId,
                                            visibility = visibility,
                                            notes = notesDraft.trim().ifBlank { null },
                                            handle = handleToUse,
                                        )
                                        result = publishedRes
                                        host.marketplaceState.markCatalogDirty()
                                        step = PublishStep.Done
                                        onPublished(publishedRes)
                                    }.onFailure { err ->
                                        error = err.message ?: YuyuStrings.t("Could not publish")
                                    }
                                    busy = false
                                }
                            },
                        )
                    }
                }
                PublishStep.Done -> {
                    val listingId = result?.listing?.id
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        MarketPillButton(
                            text = YuyuStrings.t("Done"),
                            variant = MarketPillButtonVariant.Plain,
                            onClick = onDismiss,
                        )
                        if (!listingId.isNullOrBlank()) {
                            MarketPillButton(
                                text = YuyuStrings.t("View listing"),
                                variant = MarketPillButtonVariant.Primary,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    onDismiss()
                                    onViewListing(listingId)
                                },
                            )
                        }
                    }
                }
            }
        }
    }

    if (showFolderBrowser) {
        HostFolderBrowserSheet(
            host = host,
            actionLabel = YuyuStrings.t("Choose"),
            verbLabel = YuyuStrings.t("Choose"),
            onDismiss = { showFolderBrowser = false },
            onChoose = { picked ->
                pathDraft = picked
                showFolderBrowser = false
                scope.launch { runCheck(picked) }
            },
        )
    }
}

@Composable
private fun PublishStepBreadcrumb(current: PublishStep) {
    val colors = Palette.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val steps = listOf(
            PublishStep.Choose to YuyuStrings.t("1 Choose"),
            PublishStep.Check to YuyuStrings.t("2 Check"),
            PublishStep.Done to YuyuStrings.t("3 Done"),
        )
        steps.forEachIndexed { idx, (st, label) ->
            if (idx > 0) {
                Text(text = "›", style = YuyuType.tag, color = colors.ink3)
            }
            val active = st == current
            Text(
                text = label,
                style = YuyuType.tag.copy(
                    fontSize = if (active) 13.sp else 12.sp,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                ),
                color = if (active) colors.ink else colors.ink3,
            )
        }
    }
}

@Composable
private fun PublishCheckRow(
    ok: Boolean,
    text: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = if (ok) YuyuIcon.Check else YuyuIcon.Alert,
            size = 16.dp,
            tint = if (ok) colors.success else colors.att,
            modifier = Modifier.padding(top = 2.dp),
        )
        Text(
            text = text,
            style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
    }
}

private fun shortenPublishPath(path: String): String =
    path.replace(Regex("""^/(Users|home)/[^/]+/"""), "~/")
