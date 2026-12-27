package com.anzhiyu.yuyucode.android.ui.artifacts

import android.content.res.Configuration
import android.text.format.Formatter
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.client.ShareSession.Availability
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage.*
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private class Confirmation(val action: Action, val accept: () -> Unit)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SharePageView(
    data: SharePageData, actions: ShareActions,
    autoTap: ShareAccess? = null, onTapped: () -> Unit = {},
) {
    val colors = Palette.colors
    LocalLanguageVersion.current
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val config = LocalConfiguration.current
    val scale = maxOf(LocalDensity.current.fontScale, config.fontScale)
    val pixels = LocalDensity.current.density
    val density = remember(pixels, scale) { Density(pixels, scale) }
    val motion = isSystemAnimationEnabled(LocalContext.current)
    var confirmation by remember(data.buttonKey) { mutableStateOf<Confirmation?>(null) }

    fun act(action: Action) {
        if (action == Action.Unpublish || data.plan.link && action == Action.Access(ShareAccess.PUBLIC)) {
            confirmation = Confirmation(action) { actions.act(action, true) }
        } else actions.act(action, false)
    }

    if (autoTap != null) LaunchedEffect(autoTap) {
        delay(1_000)
        data.plan.accessChange(autoTap, ended = true)?.let(::act)
        onTapped()
    }
    CompositionLocalProvider(LocalDensity provides density) {
        ModalBottomSheet(
            onDismissRequest = actions.dismiss,
            sheetState = sheet,
            dragHandle = null,
            containerColor = colors.card,
            contentColor = colors.ink,
        ) {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val width = maxWidth
                val inset = if (width < 400.dp) 16.dp else 20.dp
                val picture = data.availability == Availability.Ready && scale <= 1.3f && width <= 800.dp &&
                    config.orientation != Configuration.ORIENTATION_LANDSCAPE && config.screenHeightDp >= 560
                Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 8.dp)) {
                    Box(Modifier.fillMaxWidth()) {
                        if (data.availability == Availability.Ready) {
                            SharePageHeader(data, width, picture, motion)
                        } else {
                            Column(Modifier.padding(horizontal = inset).padding(top = 78.dp, bottom = 18.dp)) {
                                val message = data.readProblem()
                                if (message == null) {
                                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                        DotMatrix(Modifier.semantics { contentDescription = t("Loading") }, 22.dp, colors.ink2)
                                    }
                                } else {
                                    Text(message, style = YuyuType.body, color = colors.ink)
                                    if (data.availability != Availability.Forbidden && data.availability != Availability.Unsupported) {
                                        YuyuButton(t("Refresh"), actions.refresh, Modifier.fillMaxWidth().padding(top = 16.dp),
                                            style = YuyuButtonStyle.InkFill)
                                    }
                                }
                            }
                        }
                        Box(
                            Modifier.align(Alignment.TopCenter).padding(top = 7.dp).size(36.dp, 5.dp)
                                .background(if (picture) Color.White.copy(alpha = 0.85f) else colors.line, CircleShape),
                        )
                        Box(
                            Modifier.padding(start = 16.dp, top = 18.dp).size(44.dp).clip(CircleShape)
                                .background(if (picture) Color.White.copy(alpha = 0.92f) else colors.subtle)
                                .clickable(role = Role.Button, onClick = actions.dismiss),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(YuyuIcon.Close, size = 19.dp, tint = if (picture) Color(0xff1f1f1f) else colors.ink,
                                contentDescription = t("Close"))
                        }
                    }
                    if (data.availability == Availability.Ready) {
                        Column(Modifier.fillMaxWidth().padding(horizontal = inset)) {
                            ShareControls(data, actions, width - inset * 2, motion, ::act) {
                                scope.launch {
                                    sheet.hide()
                                    if (!sheet.isVisible) {
                                        actions.dismiss()
                                        actions.settings()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        confirmation?.let { pending ->
            val dismiss = { confirmation = null }
            val accept = {
                if (confirmation === pending) {
                    pending.accept()
                    confirmation = null
                }
            }
            if (pending.action == Action.Unpublish) {
                AlertDialog(
                    onDismissRequest = dismiss, containerColor = colors.card,
                    title = { Text(YuyuStrings.tf("Unpublish “%@”?", data.title), style = YuyuType.navTitle, color = colors.ink) },
                    text = { Text(t("Its link stops working for everyone who has it. The artifact stays here."),
                        style = YuyuType.body, color = colors.ink2) },
                    confirmButton = { TextButton(onClick = accept) { Text(t("Unpublish"), color = colors.dangerStrong) } },
                    dismissButton = { TextButton(onClick = dismiss) { Text(t("Cancel"), color = colors.ink2) } },
                )
            } else MakePublicDialog(onConfirm = accept, onDismiss = dismiss)
        }
    }
}

@Composable
private fun ShareControls(
    data: SharePageData, actions: ShareActions, width: Dp, motion: Boolean,
    act: (Action) -> Unit, settings: () -> Unit,
) {
    val colors = Palette.colors
    val plan = data.plan
    val idle = data.doing == null
    val fontScale = LocalDensity.current.fontScale
    val large = fontScale > 1.3f
    val section = if (motion) Modifier.fillMaxWidth().animateContentSize(tween(350)) else Modifier.fillMaxWidth()
    val item = data.page?.let(plan::item)
    val haptics = rememberYuyuHaptics()
    var copied by remember(item, data.buttonKey) { mutableStateOf<ShareOperation?>(null) }
    var copyNumber by remember { mutableIntStateOf(0) }
    LaunchedEffect(copyNumber) {
        if (copied != null) {
            delay(if (item?.code != null && copied != ShareOperation.Address) 4_000 else 2_000)
            copied = null
        }
    }
    fun share(operation: ShareOperation) {
        if (item != null && actions.share(item, operation) && operation != ShareOperation.Send) {
            copied = operation
            copyNumber++
            haptics.confirm()
        }
    }
    if (plan.link && data.page != null) {
        val page = data.page
        val kind = artifactKindPalette(data.kind)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.size(46.dp).background(kind.tint, RoundedCornerShape(11.dp)), contentAlignment = Alignment.Center) {
                YuyuIconView(kind.tileIcon, size = 24.dp, tint = kind.color)
            }
            Column(Modifier.weight(1f)) {
                Text(data.title, style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold, fontSize = 17.sp),
                    color = colors.ink, maxLines = if (large) 2 else 1, overflow = TextOverflow.Ellipsis)
                val address = if (item == null) Modifier else Modifier.pointerInput(item, data.buttonKey) {
                    detectTapGestures(onLongPress = { share(ShareOperation.Address) })
                }.semantics {
                    onLongClick(t("Copy link")) { share(ShareOperation.Address); true }
                }
                Text(if (copied == ShareOperation.Address) t("Copied") else page.shortUrl, address,
                    color = colors.ink2, style = YuyuType.body.copy(fontSize = 14.sp),
                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            }
            if (plan.open) YuyuButton(t("Open"), actions.open, style = YuyuButtonStyle.Subtle, compact = true)
        }
    }
    Column(section) {
        plan.notice?.let { kind ->
            ShareNotice(data, kind, large, actions.refresh, act)
        }
    }
    if (plan.publishTo && data.destination != null) {
        val choices = listOf(SharingTarget.KETTU to YuyuBrand.shownName(YuyuStrings.isChinese()),
            SharingTarget.CLOUDFLARE to "Cloudflare")
        val density = LocalDensity.current
        val targetWidth = 196.dp * density.fontScale
        val stacked = width < targetWidth + 100.dp * density.fontScale
        val label: @Composable () -> Unit = { Text(t("Publish to"), color = colors.ink2, style = YuyuType.body) }
        val targets: @Composable () -> Unit = {
            YuyuSegmentedControl(
                choices, data.destination, actions.target, Modifier.width(if (stacked) width else targetWidth),
                gestureKey = data.buttonKey,
                icons = if (stacked) emptyMap() else null,
                enabled = idle && !(data.failed?.what == Action.Publish &&
                    (plan.refreshProblem != null || data.failed.error.reason == "unconfirmed")),
            )
        }
        if (stacked) {
            Column(Modifier.padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { label(); targets() }
        } else {
            Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically) { label(); targets() }
        }
    }
    Column(section) {
        plan.selected?.let { selected ->
            Text(t("Who can open it"), Modifier.padding(top = 22.dp, bottom = 9.dp),
                style = YuyuType.body.copy(fontSize = 14.sp), color = colors.ink2)
            ShareAccessControl(data, selected, act)
        }
    }
    Column(section) {
        if (plan.code && item != null) {
            val code = data.page?.code.orEmpty()
            key(item, data.buttonKey) {
                PasswordRow(code, large || width < (240 + code.length * 16).dp * fontScale,
                    item.code != null, idle && plan.levels == Control.On, copied == ShareOperation.Code,
                    { share(ShareOperation.Code) }, { act(Action.NewCode) })
            }
        }
        plan.note?.takeUnless { it == Note.Cdn }?.let {
            Text(data.explanation(it), Modifier.padding(top = if (plan.link || plan.publishTo) 18.dp else 0.dp),
                style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 22.sp), color = colors.ink2)
        }
        if (plan.buttons.isNotEmpty()) Spacer(Modifier.height(if (plan.code) 18.dp else 22.dp))
    }

    key(data.buttonKey, item, plan.buttons) {
        val first = plan.buttons.firstOrNull()
        val button = Modifier.fillMaxWidth().heightIn(min = 48.dp)
        when (first) {
            Button.CopyLink, Button.CopyLinkAndCode -> if (item != null) {
                CopyAndSend(data, width, item, copied == ShareOperation.Copy, ::share)
            }
            Button.Retry, Button.Publish, Button.Publishing -> {
                val checkOnly = first == Button.Retry && plan.refreshProblem != null
                val label = when {
                    checkOnly -> t("Refresh")
                    first == Button.Retry -> t("share.retry")
                    first == Button.Publishing -> data.heading()
                    else -> t("Publish")
                }
                val blocked = first == Button.Publish && data.destination == SharingTarget.KETTU &&
                    plan.refreshProblem == Notice.Unreached
                YuyuButton(
                    label, { if (checkOnly) actions.refresh() else act(data.failed?.what ?: Action.Publish) },
                    button, YuyuButtonStyle.InkFill, enabled = idle && data.head != null && !blocked,
                    loading = first == Button.Publishing, maxLines = 2,
                )
            }
            Button.OpenSharingSettings -> YuyuButton(t("Open Settings › Sharing"), settings, button,
                YuyuButtonStyle.InkFill, maxLines = 3)
            Button.Send, null -> Unit
        }
    }
    if (plan.note == Note.Cdn || plan.note == Note.CloudflarePublic) {
        Text(data.explanation(Note.Cdn), Modifier.fillMaxWidth().padding(top = 12.dp), textAlign = TextAlign.Center,
            style = YuyuType.body.copy(fontSize = 13.sp, lineHeight = 18.sp), color = colors.ink3)
    }
    if (plan.unpublish != Control.None) key(data.buttonKey) {
        val enabled = plan.unpublish == Control.On
        Text(t("Unpublish"), Modifier.fillMaxWidth().padding(top = 4.dp)
            .clickable(enabled = enabled, role = Role.Button) { act(Action.Unpublish) }.padding(vertical = 12.dp),
            textAlign = TextAlign.Center, style = YuyuType.body.copy(fontSize = 15.sp),
            color = if (enabled) colors.dangerStrong else colors.dangerStrong.copy(alpha = 0.4f))
    }
}

@Composable
internal fun ShareAccessControl(data: SharePageData, selected: ShareAccess, act: (Action) -> Unit) {
    val plan = data.plan
    val codeLabel = t("Access code")
    YuyuSegmentedControl(
        options = listOf(ShareAccess.PRIVATE to t("Private"), ShareAccess.CODE to codeLabel,
            ShareAccess.PUBLIC to t("Public")),
        selected = selected,
        gestureKey = data.buttonKey,
        onSelect = { plan.accessChange(it, ended = true)?.let(act) },
        icons = ShareAccess.entries.associateWith { level ->
            val hint = when (level) {
                ShareAccess.PRIVATE -> t("Only you can open it, signed in to your Kettu account.")
                ShareAccess.CODE -> t("Anyone with the link and its access code can open it.")
                ShareAccess.PUBLIC -> t("Anyone with the link can open it.")
            }
            val wrappedLabel = when {
                level != ShareAccess.CODE -> null
                YuyuStrings.isChinese() -> codeLabel.chunked(2).joinToString("\n")
                else -> codeLabel.replace(' ', '\n')
            }
            YuyuSegmentIcon(level.shareIcon(), hint, wrappedLabel)
        },
        spinner = plan.spinner,
        enabled = plan.levels == Control.On,
    )
}

@Composable
private fun ShareNotice(
    data: SharePageData, notice: Notice, large: Boolean, refresh: () -> Unit, act: (Action) -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val remaining = data.status?.kettu?.storage?.let {
        Formatter.formatFileSize(context, (it.limit - it.used).toLong().coerceAtLeast(0))
    }.orEmpty()
    val (title, detail) = data.notice(notice, remaining)
    val words: @Composable () -> Unit = {
        Text(title, style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp), color = colors.ink)
        detail?.let { Text(it, style = YuyuType.body.copy(fontSize = 13.sp, lineHeight = 18.sp), color = colors.ink2) }
    }
    val controls: @Composable () -> Unit = {
        val isRetry = notice == Notice.Failed
        if (!data.plan.canRefresh && (notice == Notice.Newer || isRetry)) {
            YuyuButton(if (isRetry) t("share.retry") else t("Update"),
                { if (isRetry) data.failed?.what?.let(act) else act(Action.Update) },
                style = YuyuButtonStyle.InkFill, compact = true, enabled = data.plan.unpublish == Control.On,
                loading = data.doing == Action.Update, maxLines = 2)
        }
        if (data.plan.canRefresh && data.plan.buttons.firstOrNull() != Button.Retry) {
            YuyuButton(t("Refresh"), refresh, style = YuyuButtonStyle.InkFill, compact = true, enabled = data.doing == null)
        }
    }
    val modifier = Modifier.fillMaxWidth().padding(top = 16.dp).background(colors.subtle, RoundedCornerShape(14.dp))
        .padding(vertical = 11.dp, horizontal = 14.dp)
    key(data.buttonKey, notice) {
        if (large) Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) { words(); controls() }
        else Row(modifier, verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { words() }
            Column(Modifier.padding(start = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { controls() }
        }
    }
}

@Composable
private fun PasswordRow(
    code: String, stacked: Boolean, copyable: Boolean, changeable: Boolean, copied: Boolean,
    copy: () -> Unit, change: () -> Unit,
) {
    val colors = Palette.colors
    val label: @Composable () -> Unit = {
        Text(t("Access code"), color = colors.ink2, style = YuyuType.body.copy(fontSize = 15.sp))
    }
    val value: @Composable () -> Unit = {
        Text(if (copied) t("Copied") else code.uppercase(),
            Modifier.clickable(enabled = copyable, role = Role.Button, onClick = copy).padding(vertical = 8.dp),
            color = if (copyable) colors.ink else colors.ink3,
            style = YuyuType.navTitle.copy(fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold,
                letterSpacing = if (copied) 0.sp else 4.sp))
    }
    val changeButton: @Composable () -> Unit = {
        Text(t("share.changeCode"), Modifier.clickable(enabled = changeable, role = Role.Button, onClick = change)
            .padding(vertical = 10.dp), style = YuyuType.button,
            color = if (changeable) colors.control else colors.ink3)
    }
    val modifier = Modifier.fillMaxWidth().padding(top = 6.dp).heightIn(min = 48.dp)
    if (stacked) Column(modifier) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { label(); changeButton() }
        value()
    } else Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        label()
        Spacer(Modifier.weight(1f))
        value()
        Spacer(Modifier.width(18.dp))
        changeButton()
    }
}

@Composable
private fun CopyAndSend(
    data: SharePageData, width: Dp, item: Item, copied: Boolean, share: (ShareOperation) -> Unit,
) {
    val label = if (item.code != null) t("Copy link and code") else t("Copy link")
    val buttonText = if (!copied) label else if (item.code != null) t("Copied, clears in 60 seconds") else t("Copied")
    val copy: @Composable (Modifier) -> Unit = { modifier ->
        YuyuButton(buttonText, { share(ShareOperation.Copy) }, modifier.heightIn(min = 48.dp),
            YuyuButtonStyle.InkFill, icon = if (copied) YuyuIcon.Check else null, maxLines = Int.MAX_VALUE)
    }
    val send: @Composable (Modifier) -> Unit = { modifier ->
        YuyuButton(t("share.send"), { share(ShareOperation.Send) }, modifier.heightIn(min = 48.dp),
            YuyuButtonStyle.Subtle, enabled = item.canSend, maxLines = 2)
    }
    val measure = rememberTextMeasurer()
    val density = LocalDensity.current
    val full = if (data.plan.code) t("Copy link and code") else label
    val required = with(density) { measure.measure(full, style = YuyuType.button).size.width.toDp() } + 32.dp
    if (Button.Send !in data.plan.buttons) copy(Modifier.fillMaxWidth())
    else if (density.fontScale > 1.25f || required > (width - 10.dp) * (5f / 9f)) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            copy(Modifier.fillMaxWidth())
            send(Modifier.fillMaxWidth())
        }
    } else Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        copy(Modifier.weight(5f))
        send(Modifier.weight(4f))
    }
}
