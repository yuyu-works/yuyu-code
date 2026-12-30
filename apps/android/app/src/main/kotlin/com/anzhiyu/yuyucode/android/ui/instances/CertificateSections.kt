package com.anzhiyu.yuyucode.android.ui.instances

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.PHONE_TOP_BAR_HEIGHT_DP
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.common.quantizedPingPongPhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.common.rememberTopSafeInsetDp
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar
import com.anzhiyu.yuyucode.android.ui.settings.settingsTopBarHeightDp
import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustRecord
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.FingerprintFormat
import com.anzhiyu.yuyucode.kit.instance.FingerprintMatchResult
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceRecoveryPolicy
import kotlinx.coroutines.delay

/**
 * A page about one server with its buttons fixed at the bottom. The [notes] above them move into the
 * page when they would take too much of it, and the buttons stand on each other in large type.
 */
@Composable
internal fun ServerReviewScaffold(
    title: String,
    subtitle: String?,
    onBack: () -> Unit,
    primaryLabel: String,
    onPrimary: () -> Unit,
    primaryEnabled: Boolean = true,
    isBusy: Boolean = false,
    secondaryLabel: String? = null,
    secondaryEnabled: Boolean = true,
    onSecondary: () -> Unit = {},
    notes: List<String> = emptyList(),
    /** Why the main button got the user nowhere. */
    problem: String? = null,
    wideTwoColumn: Boolean = false,
    content: @Composable (useTwoColumns: Boolean, groupsPerLine: Int) -> Unit,
) {
    val colors = Palette.colors
    val hazeState = rememberYuyuHazeState()
    val scrollState = rememberScrollState()
    val statusTop = rememberTopSafeInsetDp()
    val fontScale = LocalDensity.current.fontScale

    CompositionLocalProvider(LocalYuyuHazeState provides hazeState) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.desk)
                .imePadding()
                .semantics { paneTitle = title },
        ) {
            val useTwoColumns = wideTwoColumn && maxWidth >= 760.dp
            // Eight groups in a row only where the fingerprint's column has the room for them.
            val groupsPerLine = if (fontScale <= 1.3f && maxWidth >= if (useTwoColumns) 900.dp else 560.dp) 8 else 4
            val maxContentWidth = if (useTwoColumns) 960.dp else 680.dp
            val notesScroll = fontScale > 1.15f || maxHeight < 600.dp
            // A clipped server name or invitation expiry loses its most important part.
            val subtitleInPage = !subtitle.isNullOrBlank() && (fontScale > 1.15f || maxWidth <= 360.dp)
            val barSubtitle = subtitle.takeUnless { subtitleInPage }
            val showsSecondary = secondaryLabel != null && maxHeight >= 380.dp

            Column(modifier = Modifier.fillMaxSize()) {
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .yuyuHazeSource(hazeState)
                            .verticalScroll(scrollState),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .widthIn(max = maxContentWidth)
                                .padding(
                                    start = 16.dp,
                                    end = 16.dp,
                                    top = statusTop + settingsTopBarHeightDp(!barSubtitle.isNullOrBlank()) + 12.dp,
                                    bottom = 24.dp,
                                ),
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            if (subtitleInPage && subtitle != null) {
                                Text(text = subtitle, style = YuyuType.facts, color = colors.ink3)
                            }
                            content(useTwoColumns, groupsPerLine)
                            if (notesScroll) ServerNotes(notes)
                        }
                    }
                    SettingsTopBar(
                        title = title,
                        subtitle = barSubtitle,
                        onBack = onBack,
                        scrolled = scrollState.value > 6,
                        overlaid = true,
                        surfaceColor = colors.desk,
                        modifier = Modifier.align(Alignment.TopCenter),
                    )
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.card)
                        .border(width = 0.5.dp, color = colors.line)
                        .navigationBarsPadding(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .widthIn(max = maxContentWidth)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (!notesScroll) ServerNotes(notes)
                        if (problem != null) {
                            Text(
                                text = problem,
                                style = YuyuType.facts,
                                color = colors.danger,
                                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                            )
                        }
                        val primary: @Composable (Modifier) -> Unit = { modifier ->
                            YuyuButton(
                                text = primaryLabel,
                                enabled = primaryEnabled,
                                loading = isBusy,
                                onClick = onPrimary,
                                modifier = modifier.heightIn(min = 48.dp),
                                maxLines = 3,
                            )
                        }
                        val secondary: @Composable (Modifier) -> Unit = { modifier ->
                            YuyuButton(
                                text = secondaryLabel.orEmpty(),
                                enabled = secondaryEnabled,
                                style = YuyuButtonStyle.Subtle,
                                onClick = onSecondary,
                                modifier = modifier.heightIn(min = 48.dp),
                                maxLines = 3,
                            )
                        }
                        if (showsSecondary && fontScale < 1.3f) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                secondary(Modifier.weight(1f))
                                primary(Modifier.weight(1.55f))
                            }
                        } else {
                            primary(Modifier.fillMaxWidth())
                            if (showsSecondary) secondary(Modifier.fillMaxWidth())
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ServerNotes(notes: List<String>) {
    notes.forEach { note ->
        Text(text = note, style = YuyuType.facts, color = Palette.colors.ink3)
    }
}

/** Holds the place of what a server is about to answer. */
@Composable
internal fun ServerLoadingCard(statusText: String) {
    val colors = Palette.colors
    val timeMs = remember30FpsTimeMsState(active = true)
    val pulse = Modifier.graphicsLayer {
        alpha = 0.55f + 0.35f * quantizedPingPongPhase(elapsedMs = timeMs.value, halfPeriodMs = 750L)
    }
    YuyuCard(modifier = Modifier.fillMaxWidth(), cornerRadius = 15.dp, padding = PaddingValues(16.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                DotMatrix(size = 15.dp, color = colors.ink3)
                Text(
                    text = statusText,
                    style = YuyuType.body,
                    color = colors.ink2,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            listOf(1f to 64.dp, 0.72f to 14.dp, 0.48f to 14.dp).forEach { (width, height) ->
                Box(
                    modifier = pulse
                        .fillMaxWidth(width)
                        .height(height)
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.subtle),
                )
            }
        }
    }
}

/** A certificate that needs nothing more from the user, with its details folded away. */
@Composable
internal fun CheckedCertificateSection(
    status: String,
    summary: String,
    certificate: CertificateInfo,
    discovery: InstanceDiscovery?,
) {
    val colors = Palette.colors
    SettingsGroupSection(
        header = YuyuInstanceStrings.t("Certificate"),
        headerTrailing = { YuyuTag(text = status, color = colors.success, background = colors.successTint) },
    ) {
        Text(
            text = summary,
            style = YuyuType.facts,
            color = colors.ink2,
            modifier = Modifier.fillMaxWidth().padding(14.dp),
        )
        SettingsRowDivider(startIndent = 14.dp)
        CertificateDetailsDisclosure(cert = certificate, discovery = discovery)
    }
}

/** What stands against a certificate the user once trusted: the old fingerprint and the new one. */
@Composable
internal fun ChangedCertificateCard(
    serverName: String,
    previous: CertificateTrustRecord,
    current: CertificateInfo,
    groupsPerLine: Int,
    onCopyDetails: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(colors.dangerTint)
            .border(1.dp, colors.dangerBorder, RoundedCornerShape(16.dp))
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Alert, size = 20.dp, tint = colors.danger)
            Text(
                text = YuyuInstanceStrings.tf("%@’s certificate changed", serverName),
                style = YuyuType.navTitle,
                color = colors.danger,
                modifier = Modifier
                    .weight(1f)
                    .semantics {
                        heading()
                        liveRegion = LiveRegionMode.Polite
                    },
            )
        }
        Text(
            text = YuyuInstanceStrings.t(
                "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
            ),
            style = YuyuType.body,
            color = colors.ink,
        )
        Text(
            text = YuyuInstanceStrings.t("Get the new fingerprint from IT. You can go on only if it matches."),
            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
            color = colors.ink2,
        )
        FingerprintGroupsBox(
            label = YuyuInstanceStrings.t("Fingerprint you trusted"),
            hex = previous.fingerprintSha256,
            compareAgainstHex = null,
            groupsPerLine = groupsPerLine,
            labelColor = colors.ink2,
        )
        FingerprintGroupsBox(
            label = YuyuInstanceStrings.t("Fingerprint received now"),
            hex = current.fingerprintSha256,
            compareAgainstHex = previous.fingerprintSha256,
            groupsPerLine = groupsPerLine,
            labelColor = colors.danger,
        )
        YuyuButton(
            text = YuyuInstanceStrings.t("Copy details"),
            icon = YuyuIcon.Copy,
            style = YuyuButtonStyle.Subtle,
            compact = true,
            onClick = onCopyDetails,
        )
    }
}

/** The fingerprint the server sent, the one from IT to hold against it, and what else the certificate says. */
@Composable
internal fun FingerprintCheckSection(
    certificate: CertificateInfo,
    host: String,
    groupsPerLine: Int,
    fromIt: @Composable () -> Unit,
) {
    val colors = Palette.colors
    SettingsGroupSection(header = YuyuInstanceStrings.t("Check the certificate")) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = YuyuInstanceStrings.t(
                    "This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server.",
                ),
                style = YuyuType.facts,
                color = colors.ink2,
            )
            FingerprintGroupsBox(
                label = YuyuInstanceStrings.t("Fingerprint from the server"),
                hex = certificate.fingerprintSha256,
                compareAgainstHex = null,
                groupsPerLine = groupsPerLine,
                labelColor = colors.ink,
            )
        }
        SettingsRowDivider(startIndent = 14.dp)
        fromIt()
        SettingsRowDivider(startIndent = 14.dp)
        FactDetailRow(
            label = YuyuInstanceStrings.t("Domain & validity"),
            note = YuyuInstanceStrings.tf("Issued to %@, valid until %@.", host, serverDate(certificate.notAfterMs)),
            action = {
                YuyuTag(
                    text = YuyuInstanceStrings.t("OK"),
                    color = colors.success,
                    background = colors.successTint,
                )
            },
        )
        SettingsRowDivider(startIndent = 14.dp)
        CertificateDetailsDisclosure(cert = certificate, discovery = null)
    }
}

/**
 * Where the user puts the fingerprint they have from IT, held against [expectedHex] as they go.
 * [source] says where one came from that they did not enter here.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ItFingerprintField(
    title: String,
    value: String,
    onValueChange: (String) -> Unit,
    expectedHex: String,
    enabled: Boolean,
    onScan: () -> Unit,
    onSubmit: () -> Unit,
    focusRequester: FocusRequester,
    source: String? = null,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val match = rememberSettledMatch(value, expectedHex)
    Column(
        modifier = Modifier.fillMaxWidth().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
            FingerprintMatchBadge(match.result)
        }
        Text(
            text = source
                ?: YuyuInstanceStrings.t("Get it in person, by phone or in a ticket, not from this page."),
            style = YuyuType.facts,
            color = colors.ink3,
        )
        ServerTextInputField(
            value = value,
            onValueChange = { onValueChange(FingerprintFormat.cleanTyped(it)) },
            label = title,
            placeholder = YuyuInstanceStrings.t("Paste the fingerprint from IT"),
            enabled = enabled,
            mono = true,
            singleLine = false,
            focusRequester = focusRequester,
            onFocusChange = match.onFocusChange,
            borderOverride = when (match.result) {
                FingerprintMatchResult.MATCH -> colors.success
                FingerprintMatchResult.MISMATCH -> colors.danger
                else -> null
            },
            visualTransformation = FingerprintGroups,
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(onDone = { onSubmit() }),
        )
        val problem = when (match.result) {
            FingerprintMatchResult.MISMATCH ->
                YuyuInstanceStrings.t("Don’t go on. This may not be your company’s server. Check with IT.")
            FingerprintMatchResult.COPIED_FROM_PAGE ->
                YuyuInstanceStrings.t("That’s the fingerprint from this page. Use the one IT gave you.")
            else -> null
        }
        if (problem != null) {
            Text(
                text = problem,
                style = YuyuType.facts,
                color = colors.danger,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = YuyuInstanceStrings.t("Paste"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                enabled = enabled,
                onClick = { clipboard.getText()?.text?.let { onValueChange(FingerprintFormat.cleanTyped(it.trim())) } },
            )
            YuyuButton(
                text = YuyuInstanceStrings.t("Scan QR code"),
                icon = YuyuIcon.Scan,
                style = YuyuButtonStyle.Subtle,
                compact = true,
                enabled = enabled,
                onClick = onScan,
            )
            if (value.isNotEmpty()) {
                YuyuButton(
                    text = YuyuInstanceStrings.t("Clear"),
                    style = YuyuButtonStyle.Ghost,
                    compact = true,
                    enabled = enabled,
                    onClick = { onValueChange("") },
                )
            }
        }
    }
}

/** A line that opens to an explanation of what it asks. */
@Composable
internal fun ServerHelpDisclosure(
    title: String,
    modifier: Modifier = Modifier,
    initiallyOpen: Boolean = false,
    content: @Composable () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    var isOpen by rememberSaveable(title) { mutableStateOf(initiallyOpen) }
    Column(modifier = modifier) {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .clickable(role = Role.Button) { isOpen = !isOpen }
                .heightIn(min = 44.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.control,
                modifier = Modifier.weight(1f, fill = false),
            )
            YuyuIconView(
                icon = if (isOpen) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                size = 14.dp,
                tint = colors.control,
            )
        }
        AnimatedVisibility(
            visible = isOpen,
            enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
            exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
        ) { content() }
    }
}

/** Whether [value] has stood still long enough to be judged. */
@Composable
internal fun rememberIsAtRest(value: String): Boolean {
    var isAtRest by remember(value) { mutableStateOf(false) }
    LaunchedEffect(value) {
        delay(TYPING_PAUSE_MS)
        isAtRest = true
    }
    return isAtRest
}

private class SettledMatch(val result: FingerprintMatchResult, val onFocusChange: (Boolean) -> Unit)

/** The comparison to show for [value]: one that is still being typed is not called wrong. */
@Composable
private fun rememberSettledMatch(value: String, expectedHex: String): SettledMatch {
    val result = remember(value, expectedHex) { FingerprintFormat.compareUserInput(value, expectedHex) }
    var isFocused by remember { mutableStateOf(false) }
    val isAtRest = rememberIsAtRest(value)
    val isUnfinished = value.length < FINGERPRINT_DIGITS && value.all { it in '0'..'9' || it in 'a'..'f' }
    val isTooEarly = result == FingerprintMatchResult.INVALID_FORMAT && isFocused && (isUnfinished || !isAtRest)
    return SettledMatch(if (isTooEarly) FingerprintMatchResult.EMPTY else result) { isFocused = it }
}

/** Shows the digits of a fingerprint in groups of four, however they were entered. */
private object FingerprintGroups : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val raw = text.text
        if (raw.isEmpty() || !raw.all { it in '0'..'9' || it in 'a'..'f' }) {
            return TransformedText(text, OffsetMapping.Identity)
        }
        return TransformedText(
            AnnotatedString(raw.chunked(4).joinToString(" ")),
            object : OffsetMapping {
                override fun originalToTransformed(offset: Int): Int = offset + if (offset == 0) 0 else (offset - 1) / 4
                override fun transformedToOriginal(offset: Int): Int = offset - offset / 5
            },
        )
    }
}

@Composable
private fun FingerprintMatchBadge(result: FingerprintMatchResult) {
    val colors = Palette.colors
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    AnimatedContent(
        targetState = result,
        transitionSpec = {
            if (animationsOn) {
                fadeIn(tween(BADGE_FADE_MS)) togetherWith fadeOut(tween(BADGE_FADE_MS)) using
                    SizeTransform(clip = false) { _, _ -> snap() }
            } else {
                EnterTransition.None togetherWith ExitTransition.None using null
            }
        },
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        label = "fingerprint_match",
    ) { shown ->
        when (shown) {
            FingerprintMatchResult.MATCH -> YuyuTag(
                text = YuyuInstanceStrings.t("They match"),
                color = colors.success,
                background = colors.successTint,
            )
            FingerprintMatchResult.MISMATCH -> YuyuTag(
                text = YuyuInstanceStrings.t("They don’t match"),
                color = colors.danger,
                background = colors.dangerTint,
            )
            FingerprintMatchResult.INVALID_FORMAT -> YuyuTag(
                text = YuyuInstanceStrings.t("Invalid format"),
                color = colors.warning,
                background = colors.warningTint,
            )
            FingerprintMatchResult.EMPTY, FingerprintMatchResult.COPIED_FROM_PAGE -> Unit
        }
    }
}

/**
 * A fingerprint in groups of four digits, with those that differ from [compareAgainstHex] marked. It
 * cannot be selected: copied from here and pasted back, it would pass the check it is there for.
 */
@Composable
private fun FingerprintGroupsBox(
    label: String,
    hex: String,
    compareAgainstHex: String?,
    groupsPerLine: Int,
    labelColor: Color,
) {
    val colors = Palette.colors
    val groups = remember(hex) {
        (FingerprintFormat.normalizeInput(hex) ?: hex).chunked(4)
    }
    val baselineGroups = remember(compareAgainstHex) {
        compareAgainstHex?.let { (FingerprintFormat.normalizeInput(it) ?: it).chunked(4) }
    }
    val speechText = remember(label, groups) {
        "$label, ${groups.joinToString(", ")}"
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .clearAndSetSemantics { contentDescription = speechText },
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = labelColor,
        )
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            val rows = groups.chunked(groupsPerLine)
            rows.forEachIndexed { rowIndex, rowGroups ->
                val lineText = buildAnnotatedString {
                    rowGroups.forEachIndexed { colIndex, grp ->
                        if (colIndex > 0) append(" ")
                        val globalIdx = rowIndex * groupsPerLine + colIndex
                        val differs = baselineGroups != null && baselineGroups.getOrNull(globalIdx) != grp
                        if (differs) {
                            withStyle(
                                SpanStyle(
                                    color = colors.danger,
                                    fontWeight = FontWeight.Bold,
                                    background = colors.dangerTint,
                                ),
                            ) {
                                append(grp)
                            }
                        } else {
                            withStyle(SpanStyle(color = colors.ink)) {
                                append(grp)
                            }
                        }
                    }
                }
                Text(
                    text = lineText,
                    style = YuyuType.mono.copy(
                        fontFamily = YuyuMonoFont,
                        fontSize = 13.sp,
                        lineHeight = 20.sp,
                        fontWeight = FontWeight.Medium,
                    ),
                )
            }
        }
    }
}

@Composable
private fun CertificateDetailsDisclosure(
    cert: CertificateInfo,
    discovery: InstanceDiscovery?,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    var expanded by remember(cert.fingerprintSha256) { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button) { expanded = !expanded }
            .heightIn(min = 48.dp)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = if (expanded) YuyuInstanceStrings.t("Hide details") else YuyuInstanceStrings.t("Details"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink2,
            )
            YuyuIconView(
                icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                size = 15.dp,
                tint = colors.ink3,
            )
        }
        AnimatedVisibility(
            visible = expanded,
            enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
            exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                discovery?.let { disc ->
                    DetailMonoLine(YuyuInstanceStrings.t("Server ID"), disc.instanceId)
                    disc.oidcProvider?.issuer?.let { issuer ->
                        DetailMonoLine(YuyuInstanceStrings.t("Sign-in service"), issuer)
                    }
                    DetailMonoLine(YuyuInstanceStrings.t("Minimum version"), disc.minimumClientVersion)
                }
                DetailMonoLine(YuyuInstanceStrings.t("Issuer"), cert.issuer)
                DetailMonoLine(
                    YuyuInstanceStrings.t("Valid"),
                    YuyuInstanceStrings.tf("%@ to %@", serverDate(cert.notBeforeMs), serverDate(cert.notAfterMs)),
                )
                DetailMonoLine(YuyuInstanceStrings.t("Full fingerprint (SHA-256)"), cert.fingerprintSha256)
            }
        }
    }
}

@Composable
private fun DetailMonoLine(label: String, value: String) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
        )
        Text(
            text = value,
            style = YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 11.5.sp, lineHeight = 16.sp),
            color = colors.ink2,
        )
    }
}

@Composable
internal fun EgressDisclosureSection(policy: EffectiveInstancePolicy) {
    val colors = Palette.colors
    SettingsGroupSection(
        header = YuyuInstanceStrings.t("Internet use"),
        headerTrailing = {
            YuyuTag(
                text = if (policy.isPrivateInstance) YuyuInstanceStrings.t("Off") else YuyuInstanceStrings.t("On"),
                color = colors.ink2,
                background = colors.subtle,
            )
        },
        contentPadding = PaddingValues(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (policy.isPrivateInstance) {
                PolicyBulletRow(
                    icon = YuyuIcon.Globe,
                    iconTint = colors.ink2,
                    title = YuyuInstanceStrings.t("No official service, public relays, marketplace or public updates"),
                    detail = YuyuInstanceStrings.t("Everything goes through your company’s network"),
                )
            }
            if (policy.allowedModelHosts.isNotEmpty()) {
                PolicyBulletRow(
                    icon = YuyuIcon.Cpu,
                    iconTint = colors.ink2,
                    title = YuyuInstanceStrings.t("Models"),
                    detail = policy.allowedModelHosts.joinToString(", "),
                )
            }
            if (policy.allowedCodeHosts.isNotEmpty()) {
                PolicyBulletRow(
                    icon = YuyuIcon.Branch,
                    iconTint = colors.ink2,
                    title = YuyuInstanceStrings.t("Code"),
                    detail = policy.allowedCodeHosts.joinToString(", "),
                )
            }
        }
    }
}

@Composable
internal fun RecoveryDisclosureSection(recovery: InstanceRecoveryPolicy) {
    val colors = Palette.colors
    val eachTeamDecides = recovery == InstanceRecoveryPolicy.COMPANY_OPTIONAL
    SettingsGroupSection(
        header = YuyuInstanceStrings.t("Who can recover team content"),
        headerTrailing = {
            YuyuTag(
                text = if (eachTeamDecides) {
                    YuyuInstanceStrings.t("Each team decides")
                } else {
                    YuyuInstanceStrings.t("Members only")
                },
                color = if (eachTeamDecides) colors.ink2 else colors.success,
                background = if (eachTeamDecides) colors.subtle else colors.successTint,
            )
        },
        contentPadding = PaddingValues(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (eachTeamDecides) {
                PolicyBulletRow(
                    icon = YuyuIcon.Users,
                    iconTint = colors.ink2,
                    title = YuyuInstanceStrings.t("Teams can choose to let your company recover content"),
                    detail = YuyuInstanceStrings.t(
                        "It takes two people to approve, goes to one chosen device, and is always on record. Before you join a team, you’ll see what it chose.",
                    ),
                )
            } else {
                PolicyBulletRow(
                    icon = YuyuIcon.CheckCircle,
                    iconTint = colors.success,
                    title = YuyuInstanceStrings.t("Only members’ devices can open team content"),
                    detail = YuyuInstanceStrings.t("Not your company, not the server’s admins."),
                )
            }
            PolicyBulletRow(
                icon = YuyuIcon.CheckCircle,
                iconTint = colors.success,
                title = YuyuInstanceStrings.t("Your own content isn’t included"),
                detail = YuyuInstanceStrings.t("Your skills, prompts, memory and sessions never go up."),
            )
        }
    }
}

@Composable
internal fun PolicyBulletRow(
    icon: YuyuIcon,
    iconTint: Color,
    title: String,
    detail: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 18.dp,
            tint = iconTint,
            modifier = Modifier.padding(top = 2.dp),
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            Text(
                text = detail,
                style = YuyuType.facts.copy(lineHeight = 18.sp),
                color = colors.ink3,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FactDetailRow(
    label: String,
    note: String? = null,
    value: String? = null,
    monoTag: String? = null,
    action: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier.fillMaxWidth().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = label,
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                if (!value.isNullOrBlank()) {
                    Text(
                        text = value,
                        style = YuyuType.body.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                }
                if (!monoTag.isNullOrBlank()) {
                    Text(
                        text = monoTag,
                        style = YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 12.5.sp),
                        color = colors.ink2,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    )
                }
                action?.invoke()
            }
        }
        if (!note.isNullOrBlank()) {
            Text(
                text = note,
                style = YuyuType.facts.copy(lineHeight = 18.sp),
                color = colors.ink3,
            )
        }
    }
}

@Composable
internal fun ServerTextInputField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    placeholder: String,
    enabled: Boolean = true,
    mono: Boolean = false,
    singleLine: Boolean = true,
    focusRequester: FocusRequester? = null,
    onFocusChange: (Boolean) -> Unit = {},
    borderOverride: Color? = null,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    val textStyle = (if (mono) YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 13.5.sp) else YuyuType.body)
        .copy(color = colors.ink)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = if (singleLine) 46.dp else 72.dp)
            .clip(shape)
            .background(colors.subtle)
            .border(
                width = if (borderOverride != null) 1.25.dp else 0.75.dp,
                color = borderOverride ?: colors.lineStrong,
                shape = shape,
            )
            .padding(horizontal = 12.dp, vertical = 11.dp),
        contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
    ) {
        if (value.isEmpty()) {
            Text(
                text = placeholder,
                style = textStyle.copy(color = colors.faint),
                modifier = Modifier.clearAndSetSemantics {},
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            singleLine = singleLine,
            textStyle = textStyle,
            visualTransformation = visualTransformation,
            cursorBrush = SolidColor(colors.control),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            modifier = Modifier
                .fillMaxWidth()
                .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier)
                .onFocusChanged { onFocusChange(it.isFocused) }
                .semantics { contentDescription = label },
        )
    }
}

private const val BADGE_FADE_MS = 180
private const val TYPING_PAUSE_MS = 1_500L
private const val FINGERPRINT_DIGITS = 64
