package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.client.deleteListing
import com.anzhiyu.yuyucode.kit.client.marketPublished
import com.anzhiyu.yuyucode.kit.client.updateListing
import com.anzhiyu.yuyucode.kit.client.versionFiles
import com.anzhiyu.yuyucode.kit.client.withdrawVersion
import com.anzhiyu.yuyucode.kit.model.ListingChange
import com.anzhiyu.yuyucode.kit.model.ListingVisibility
import com.anzhiyu.yuyucode.kit.model.MarketPublished
import com.anzhiyu.yuyucode.kit.model.MarketVersionFiles
import com.anzhiyu.yuyucode.kit.model.MineListing
import com.anzhiyu.yuyucode.kit.model.MineVersion
import com.anzhiyu.yuyucode.kit.model.VersionStatus

// ============================================================================
// MarketListingScreen: Dedicated single-column creator listing page (y2-listing)
// 30-day Canvas install chart, Versions with Fix in a session / Files / Withdraw,
// Checks, Who can find it, Edit details, View as others see it, Delete.
// ============================================================================

@Composable
fun MarketListingScreen(
    app: AppModel,
    host: HostModel,
    listingId: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val publisher = rememberPublishingAccount(host, hostUi, onBack) ?: return
    val revision = hostUi.marketPublishedRevision
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var published by remember(host.id) { mutableStateOf<MarketPublished?>(null) }
    var loading by remember(host.id, listingId) { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var showOverflowMenu by remember { mutableStateOf(false) }
    var showPublishSheet by remember { mutableStateOf(false) }
    var showVisibilitySheet by remember { mutableStateOf(false) }
    var showEditSheet by remember { mutableStateOf(false) }
    var filesVersion by remember { mutableStateOf<Pair<String, MarketVersionFiles>?>(null) }
    var confirmWithdrawVersion by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }

    suspend fun reload() {
        loading = true
        error = null
        val response = runCatching { host.client.marketPublished() }
        if (host.state.value.marketPublishedRevision != revision) return
        response.onSuccess { result ->
            published = result.takeIf {
                it.account?.publishing == true && it.account?.email == publisher.email
            }
            if (published == null) onBack() else error = published?.error
        }.onFailure { error = it.message ?: YuyuStrings.t("Could not load listing") }
        loading = false
    }

    LaunchedEffect(host, listingId, revision) { reload() }

    val listing = remember(published, listingId) {
        published?.mine?.listings?.firstOrNull { it.id == listingId }
    }
    val originPath = published?.origins?.get(listingId)?.path
    val iconUrl = published?.icons?.get(listingId)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        MarketTopBar(
            title = "",
            onBack = onBack,
            showDivider = false,
            trailing = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (listing != null) {
                        MarketTonalSmallButton(
                            text = YuyuStrings.t("New version"),
                            enabled = !busy,
                            onClick = { showPublishSheet = true },
                        )
                    }
                    Box {
                        MarketIconButton(
                            icon = YuyuIcon.More,
                            enabled = !busy && listing != null,
                            onClick = { showOverflowMenu = true },
                        )
                        DropdownMenu(
                            expanded = showOverflowMenu,
                            onDismissRequest = { showOverflowMenu = false },
                            containerColor = colors.card,
                        ) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Edit details"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    showEditSheet = true
                                },
                            )
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Change who can find it"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    showVisibilitySheet = true
                                },
                            )
                            if (listing?.visibility == ListingVisibility.EVERYONE) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Unlist"), color = colors.ink) },
                                    onClick = {
                                        showOverflowMenu = false
                                        scope.launch {
                                            busy = true
                                            error = null
                                            runCatching {
                                                host.client.updateListing(
                                                    id = listingId,
                                                    change = ListingChange(visibility = ListingVisibility.UNLISTED),
                                                )
                                                app.showToast(YuyuStrings.t("Visibility updated"))
                                                reload()
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                            }
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("View as others see it"), color = colors.ink) },
                                onClick = {
                                    showOverflowMenu = false
                                    onNavigate(AppRoute.MarketItem(host.id, "community", listingId))
                                },
                            )
                            HorizontalDivider(color = colors.lineSubtle)
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Delete listing"), color = colors.dangerStrong) },
                                onClick = {
                                    showOverflowMenu = false
                                    confirmDelete = true
                                },
                            )
                        }
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            val problem = error
            if (!problem.isNullOrBlank()) {
                item(key = "listing_error") {
                    MarketBanner(text = problem, tone = "danger")
                    MarketTonalSmallButton(
                        text = YuyuStrings.t("Retry"),
                        enabled = !loading && !busy,
                        onClick = { scope.launch { reload() } },
                    )
                }
                if (listing == null) return@LazyColumn
            }

            if (loading && listing == null) {
                item(key = "listing_loading") { MarketLoadingCard(YuyuStrings.t("Loading listing…")) }
                return@LazyColumn
            }

            if (listing == null) {
                item(key = "listing_missing") {
                    MarketGroupedCard {
                        Box(modifier = Modifier.padding(16.dp)) {
                            Text(
                                text = YuyuStrings.t("This listing could not be found."),
                                style = YuyuType.body,
                                color = colors.ink3,
                            )
                        }
                    }
                }
                return@LazyColumn
            }

            val kindIcon = when (listing.kind) {
                "workflow" -> YuyuIcon.Workflow
                "skill" -> YuyuIcon.Sparkles
                "mcp-server" -> YuyuIcon.Mcp
                "theme" -> YuyuIcon.Paint
                else -> YuyuIcon.Puzzle
            }

            // 1. Hero
            item(key = "listing_hero") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        MarketIconTile(
                            title = listing.name,
                            iconUrl = iconUrl,
                            fallbackIcon = kindIcon,
                            size = 60.dp,
                            cornerRadius = 15.dp,
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Text(
                                text = listing.name,
                                style = YuyuType.navTitle.copy(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                                color = colors.ink,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "${formatListingKindLabel(listing.kind)} · ${formatVisibilityLabel(listing.visibility)} · @${listing.handle}/${listing.slug}",
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    // Status pills (live version + pending/refused review versions)
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        listing.current?.takeIf { it.isNotBlank() }?.let { liveVer ->
                            MarketStatusPill(
                                text = YuyuStrings.tf("%@ is live", liveVer),
                                tone = "ok",
                            )
                        }
                        listing.reviewVersions.firstOrNull()?.let { rev ->
                            when (rev.status) {
                                VersionStatus.REFUSED -> MarketStatusPill(
                                    text = YuyuStrings.tf("%@ changes requested", rev.version),
                                    tone = "warn",
                                )
                                VersionStatus.HELD -> MarketStatusPill(
                                    text = YuyuStrings.tf("%@ in review", rev.version),
                                    tone = "muted",
                                )
                                else -> Unit
                            }
                        }
                        if (listing.takenDown != null) {
                            MarketStatusPill(text = YuyuStrings.t("Taken down"), tone = "danger")
                        }
                    }

                    if (listing.takenDown != null) {
                        MarketBanner(
                            text = listing.takenDown!!.reason.ifBlank { YuyuStrings.t("Taken down by review.") },
                            tone = "danger",
                        )
                    }
                }
            }

            // 2. Installs, last 30 days (Canvas bar chart from real listing.installs.days)
            item(key = "listing_installs_chart") {
                val days = listing.installs.days
                val last30 = days.sum()
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MarketSectionHeader(title = YuyuStrings.t("Installs, last 30 days"))
                    MarketGroupedCard {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(24.dp),
                            ) {
                                Column {
                                    Text(
                                        text = last30.toString(),
                                        style = YuyuType.navTitle.copy(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = YuyuStrings.t("Last 30 days"),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                                Column {
                                    Text(
                                        text = listing.installs.total.toString(),
                                        style = YuyuType.navTitle.copy(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = YuyuStrings.t("All time"),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                                Column {
                                    Text(
                                        text = "+${listing.installs.week}",
                                        style = YuyuType.navTitle.copy(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                                        color = colors.added,
                                    )
                                    Text(
                                        text = YuyuStrings.t("This week"),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                            }

                            if (days.isNotEmpty()) {
                                ListingInstallsBarChart(
                                    days = days,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(84.dp),
                                )
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = YuyuStrings.tf("%lld days ago", days.size),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                    Text(
                                        text = YuyuStrings.t("Today"),
                                        style = YuyuType.tag,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 3. Versions history
            if (listing.versions.isNotEmpty()) {
                item(key = "listing_versions") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MarketSectionHeader(
                            title = YuyuStrings.t("Versions"),
                            count = listing.versions.size,
                        )
                        MarketGroupedCard {
                            listing.versions.forEachIndexed { idx, ver ->
                                if (idx > 0) MarketCardDivider()
                                ListingVersionRow(
                                    listing = listing,
                                    version = ver,
                                    busy = busy,
                                    onFixInSession = {
                                        val prompt = buildFixInSessionPrompt(listing, ver, originPath)
                                        onNavigate(
                                            AppRoute.NewSession(
                                                NewSessionTarget(
                                                    hostId = host.id,
                                                    projectPath = originPath,
                                                    draft = prompt,
                                                ),
                                            ),
                                        )
                                    },
                                    onViewFiles = {
                                        busy = true
                                        error = null
                                        scope.launch {
                                            runCatching {
                                                val res = host.client.versionFiles(listing.id, ver.version)
                                                filesVersion = ver.version to res
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                    onWithdraw = { confirmWithdrawVersion = ver.version },
                                )
                            }
                        }
                    }
                }
            }

            // 4. Checks on latest/current version
            val checkedVersion = listing.versions.firstOrNull { it.checks.isNotEmpty() }
            if (checkedVersion != null) {
                item(key = "listing_checks") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        MarketSectionHeader(title = YuyuStrings.tf("Checks on %@", checkedVersion.version))
                        MarketGroupedCard {
                            checkedVersion.checks.forEachIndexed { idx, chk ->
                                if (idx > 0) MarketCardDivider()
                                val passed = chk.result == "passed"
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.Top,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(
                                        icon = if (passed) YuyuIcon.Check else YuyuIcon.Info,
                                        size = 16.dp,
                                        tint = if (passed) colors.success else colors.ink3,
                                        modifier = Modifier.padding(top = 2.dp),
                                    )
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = listOfNotNull(chk.check, chk.target?.takeIf { it.isNotBlank() }).joinToString(" · "),
                                            style = YuyuType.facts.copy(fontSize = 14.sp),
                                            color = colors.ink,
                                        )
                                        chk.note?.takeIf { it.isNotBlank() }?.let { note ->
                                            Text(text = note, style = YuyuType.tag, color = colors.ink3)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 5. Who can find it + actions card
            item(key = "listing_visibility") {
                val visSubtitle = when (listing.visibility) {
                    ListingVisibility.EVERYONE -> YuyuStrings.t("Anyone can find and install it.")
                    ListingVisibility.ONLY_ME -> YuyuStrings.t("Not listed; syncs only to your computers.")
                    ListingVisibility.UNLISTED -> YuyuStrings.t("Only people with the link can find and install it.")
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MarketSectionHeader(title = YuyuStrings.t("Who can find it"))
                    MarketGroupedCard {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            YuyuIconView(
                                icon = if (listing.visibility == ListingVisibility.ONLY_ME) YuyuIcon.Key else YuyuIcon.Globe,
                                size = 18.dp,
                                tint = colors.ink2,
                            )
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = formatVisibilityLabel(listing.visibility),
                                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                Text(text = visSubtitle, style = YuyuType.facts, color = colors.ink3)
                            }
                        }
                        MarketCardDivider()
                        ListingActionRow(
                            icon = YuyuIcon.Edit,
                            text = YuyuStrings.t("Change who can find it"),
                            onClick = { showVisibilitySheet = true },
                        )
                        MarketCardDivider()
                        ListingActionRow(
                            icon = YuyuIcon.External,
                            text = YuyuStrings.t("View as others see it"),
                            onClick = { onNavigate(AppRoute.MarketItem(host.id, "community", listing.id)) },
                        )
                    }
                }
            }

            // 6. Delete listing card
            item(key = "listing_delete") {
                MarketGroupedCard {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = !busy) { confirmDelete = true }
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Delete listing"),
                            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                            color = colors.dangerStrong,
                        )
                        Text(
                            text = YuyuStrings.t("All published versions will be permanently removed from Marketplace."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        }
    }

    if (showPublishSheet && listing != null) {
        MarketPublishWizardSheet(
            app = app,
            host = host,
            hostName = hostUi.name,
            initialPath = originPath,
            onPublished = { scope.launch { reload() } },
            onViewListing = { showPublishSheet = false },
            onDismiss = { showPublishSheet = false },
        )
    }

    if (showVisibilitySheet && listing != null) {
        ListingVisibilitySheet(
            current = listing.visibility,
            busy = busy,
            onSelect = { nextVis ->
                showVisibilitySheet = false
                if (nextVis != listing.visibility) {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                            host.client.updateListing(listing.id, ListingChange(visibility = nextVis))
                            app.showToast(YuyuStrings.t("Updated visibility"))
                            reload()
                        }.onFailure { error = it.message }
                        busy = false
                    }
                }
            },
            onDismiss = { showVisibilitySheet = false },
        )
    }

    if (showEditSheet && listing != null) {
        ListingEditDetailsSheet(
            listing = listing,
            busy = busy,
            onSave = { name, desc ->
                showEditSheet = false
                val change = listing.allowed(
                    ListingChange(
                        name = name.takeIf { it != listing.name },
                        description = desc.takeIf { it != listing.description },
                    ),
                )
                if (!change.isEmpty) {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching {
                            host.client.updateListing(listing.id, change)
                            app.showToast(YuyuStrings.t("Listing updated"))
                            reload()
                        }.onFailure { error = it.message }
                        busy = false
                    }
                }
            },
            onDismiss = { showEditSheet = false },
        )
    }

    filesVersion?.let { (ver, data) ->
        VersionFilesPreviewSheet(
            version = ver,
            data = data,
            onDismiss = { filesVersion = null },
        )
    }

    confirmWithdrawVersion?.let { ver ->
        AlertDialog(
            onDismissRequest = { confirmWithdrawVersion = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Withdraw version %@?", ver)) },
            text = { Text(YuyuStrings.t("This version will no longer be offered to new installs.")) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmWithdrawVersion = null
                        busy = true
                        scope.launch {
                            runCatching {
                                host.client.withdrawVersion(listingId, ver)
                                app.showToast(YuyuStrings.t("Version withdrawn"))
                                reload()
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Withdraw"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmWithdrawVersion = null }) {
                    Text(YuyuStrings.t("Cancel"))
                }
            },
        )
    }

    if (confirmDelete && listing != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Delete %@?", listing.name)) },
            text = { Text(YuyuStrings.t("All published versions will be permanently removed from Marketplace.")) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        busy = true
                        scope.launch {
                            runCatching {
                                host.client.deleteListing(listing.id)
                                host.marketplaceState.markCatalogDirty()
                                app.showToast(YuyuStrings.t("Listing deleted"))
                                onBack()
                            }.onFailure { error = it.message }
                            busy = false
                        }
                    },
                ) { Text(YuyuStrings.t("Delete"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) {
                    Text(YuyuStrings.t("Cancel"))
                }
            },
        )
    }
}

@Composable
private fun ListingInstallsBarChart(
    days: List<Int>,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val maxVal = (days.maxOrNull() ?: 0).coerceAtLeast(1)
    val barColor = colors.ink3.copy(alpha = 0.35f)
    val latestBarColor = colors.control

    Canvas(modifier = modifier) {
        val count = days.size
        if (count == 0) return@Canvas
        val gapPx = 3.dp.toPx()
        val totalGap = gapPx * (count - 1).coerceAtLeast(0)
        val barWidth = ((size.width - totalGap) / count).coerceAtLeast(2.dp.toPx())
        val radius = CornerRadius(3.dp.toPx(), 3.dp.toPx())
        val minHeight = 3.dp.toPx()

        days.forEachIndexed { index, value ->
            val ratio = value.toFloat() / maxVal.toFloat()
            val barHeight = (size.height * ratio).coerceAtLeast(minHeight)
            val left = index * (barWidth + gapPx)
            val top = size.height - barHeight
            drawRoundRect(
                color = if (index == count - 1) latestBarColor else barColor,
                topLeft = Offset(left, top),
                size = Size(barWidth, barHeight),
                cornerRadius = radius,
            )
        }
    }
}

@Composable
private fun ListingVersionRow(
    listing: MineListing,
    version: MineVersion,
    busy: Boolean,
    onFixInSession: () -> Unit,
    onViewFiles: () -> Unit,
    onWithdraw: () -> Unit,
) {
    val colors = Palette.colors
    val (pillLabel, pillTone) = when (version.status) {
        VersionStatus.LIVE -> YuyuStrings.t("Live") to "ok"
        VersionStatus.HELD -> YuyuStrings.t("In review") to "muted"
        VersionStatus.REFUSED -> YuyuStrings.t("Changes requested") to "warn"
        VersionStatus.WITHDRAWN -> YuyuStrings.t("Withdrawn") to "muted"
        VersionStatus.UNKNOWN -> YuyuStrings.t("Unknown") to "muted"
    }
    val dateLabel = formatIsoShortDate(version.publishedAt)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = version.version,
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
            )
            MarketStatusPill(text = pillLabel, tone = pillTone)
            Spacer(Modifier.weight(1f))
            if (dateLabel != null) {
                Text(text = dateLabel, style = YuyuType.tag, color = colors.ink3)
            }
        }

        val detailLine = when {
            version.refusal != null && version.refusal!!.reason.isNotBlank() -> "\"${version.refusal!!.reason}\""
            version.notes.isNotBlank() -> version.notes
            else -> YuyuStrings.tf("%lld files · %@", version.files, formatMarketBytes(version.bytes))
        }
        if (version.status == VersionStatus.REFUSED) {
            SelectionContainer {
                Text(
                    text = detailLine,
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }
        } else {
            Text(
                text = detailLine,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (version.status == VersionStatus.REFUSED) {
                MarketTonalSmallButton(
                    text = YuyuStrings.t("Fix in a session"),
                    enabled = !busy,
                    onClick = onFixInSession,
                )
            }
            Text(
                text = YuyuStrings.t("Files"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.primaryInk,
                modifier = Modifier.clickable(enabled = !busy, onClick = onViewFiles),
            )
            if (version.status == VersionStatus.LIVE || version.status == VersionStatus.HELD) {
                Text(
                    text = YuyuStrings.t("Withdraw"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.dangerStrong,
                    modifier = Modifier.clickable(enabled = !busy, onClick = onWithdraw),
                )
            }
        }
    }
}

@Composable
private fun ListingActionRow(
    icon: YuyuIcon,
    text: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = icon, size = 16.dp, tint = colors.primaryInk)
        Text(
            text = text,
            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
            color = colors.primaryInk,
            modifier = Modifier.weight(1f),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ListingVisibilitySheet(
    current: ListingVisibility,
    busy: Boolean,
    onSelect: (ListingVisibility) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(title = YuyuStrings.t("Who can find it"), onClose = onDismiss)
            MarketGroupedCard {
                MarketRadioRow(
                    selected = current == ListingVisibility.EVERYONE,
                    title = YuyuStrings.t("Everyone"),
                    subtitle = YuyuStrings.t("Listed in Discover after a quick review"),
                    onClick = { if (!busy) onSelect(ListingVisibility.EVERYONE) },
                )
                MarketCardDivider()
                MarketRadioRow(
                    selected = current == ListingVisibility.ONLY_ME,
                    title = YuyuStrings.t("Only you"),
                    subtitle = YuyuStrings.t("Not listed; syncs to your other computers"),
                    onClick = { if (!busy) onSelect(ListingVisibility.ONLY_ME) },
                )
                MarketCardDivider()
                MarketRadioRow(
                    selected = current == ListingVisibility.UNLISTED,
                    title = YuyuStrings.t("Unlisted"),
                    subtitle = YuyuStrings.t("Only people with the link can find and install it"),
                    onClick = { if (!busy) onSelect(ListingVisibility.UNLISTED) },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ListingEditDetailsSheet(
    listing: MineListing,
    busy: Boolean,
    onSave: (String, String) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var nameDraft by remember(listing.id) { mutableStateOf(listing.name) }
    var descDraft by remember(listing.id) { mutableStateOf(listing.description) }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(title = YuyuStrings.t("Edit details"), onClose = onDismiss)
            if (listing.textLocked == true) {
                Text(
                    text = YuyuStrings.t("The name, line and about are reviewed, so they can’t be edited here. Change your files and publish them with “New version…”. The new text replaces this once approved."),
                    style = YuyuType.facts,
                    color = Palette.colors.ink3,
                )
            } else {
                MarketSectionHeader(title = YuyuStrings.t("Name"))
                MarketTextField(value = nameDraft, onValueChange = { nameDraft = it }, placeholder = listing.name)
                MarketSectionHeader(title = YuyuStrings.t("Description"))
                MarketTextField(value = descDraft, onValueChange = { descDraft = it }, placeholder = YuyuStrings.t("One-line summary"))
                MarketPillButton(
                    text = YuyuStrings.t("Save"),
                    variant = MarketPillButtonVariant.Primary,
                    loading = busy,
                    enabled = !busy && nameDraft.trim().isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { onSave(nameDraft.trim(), descDraft.trim()) },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun VersionFilesPreviewSheet(
    version: String,
    data: MarketVersionFiles,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MarketSheetHeader(
                title = YuyuStrings.tf("Files in %@", version),
                onClose = onDismiss,
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
            ) {
                if (data.files.isEmpty()) {
                    MarketGroupedCard {
                        Box(modifier = Modifier.padding(16.dp)) {
                            Text(text = YuyuStrings.t("No files uploaded for this version."), style = YuyuType.facts, color = colors.ink3)
                        }
                    }
                } else {
                    MarketGroupedCard {
                        data.files.forEachIndexed { idx, f ->
                            if (idx > 0) MarketCardDivider()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = f.path,
                                    style = YuyuType.code,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = formatMarketBytes(f.size),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
