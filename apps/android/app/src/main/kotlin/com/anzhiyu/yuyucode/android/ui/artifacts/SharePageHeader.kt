package com.anzhiyu.yuyucode.android.ui.artifacts

import android.graphics.BitmapFactory
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.*
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.kit.model.SharePage.Scene
import com.anzhiyu.yuyucode.kit.model.SharePage.Sub

private val PictureInk = Color(0xff1c2750)
private data class Painting(val name: String, val bitmap: ImageBitmap)

@Composable
internal fun SharePageHeader(data: SharePageData, width: Dp, picture: Boolean, motion: Boolean) {
    val colors = Palette.colors
    val narrow = width < 400.dp
    val scene = data.plan.scene ?: return
    val title = data.heading()
    if (!picture) {
        Column(Modifier.padding(horizontal = if (narrow) 16.dp else 20.dp).padding(top = 74.dp, bottom = 18.dp)) {
            Text(title, Modifier.semantics { heading() }, color = colors.ink, style = YuyuType.pageTitle)
            data.plan.sub.flatten().forEach { part ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (part == Sub.Watching) YuyuIconView(YuyuIcon.Eye, size = 16.dp, tint = colors.ink2)
                    Text(data.subtitle(part), color = colors.ink2, style = YuyuType.body)
                }
            }
        }
        return
    }

    val dark = colors.isDark
    val name = scene.name.lowercase() + if (dark && scene != Scene.Private) "-dark" else ""
    val assets = LocalContext.current.assets
    var current by remember { mutableStateOf<Painting?>(null) }
    var outgoing by remember { mutableStateOf<Painting?>(null) }
    val fade = remember { Animatable(1f) }
    LaunchedEffect(name, motion) {
        outgoing = null
        fade.snapTo(1f)
        if (current?.name == name) return@LaunchedEffect
        val image = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            assets.open("share-page/$name.webp").use { BitmapFactory.decodeStream(it)?.asImageBitmap() }
        } ?: return@LaunchedEffect
        if (motion && current != null) {
            outgoing = current
            fade.snapTo(0f)
        }
        current = Painting(name, image)
        if (outgoing != null) fade.animateTo(1f, tween(450))
        outgoing = null
    }

    val overlap = if (data.plan.link) 26.dp else 4.dp
    Box(
        Modifier.fillMaxWidth().layout { measurable, constraints ->
            val placeable = measurable.measure(constraints)
            layout(placeable.width, (placeable.height - overlap.roundToPx()).coerceAtLeast(0)) {
                placeable.place(0, 0)
            }
        }.aspectRatio(1.5f).clipToBounds().background(colors.card),
    ) {
        outgoing?.let {
            Image(it.bitmap, null, Modifier.matchParentSize().graphicsLayer { alpha = 1f - fade.value },
                contentScale = ContentScale.FillBounds)
        }
        current?.let {
            Image(
                it.bitmap, null,
                Modifier.matchParentSize().graphicsLayer {
                    alpha = fade.value
                    scaleX = 1f + 0.03f * (1f - fade.value)
                    scaleY = scaleX
                },
                contentScale = ContentScale.FillBounds,
            )
        }
        val sunset = dark && scene == Scene.Code && data.plan.sub.size > 1
        if (sunset || !dark && scene == Scene.Public) {
            Spacer(Modifier.matchParentSize().shade(sunset))
        }
        val white = dark || scene == Scene.Private || scene == Scene.Public
        val ink = if (current?.name != name) colors.ink else if (white) Color.White else PictureInk
        Box(Modifier.graphicsLayer { alpha = if (current?.name != name) 0f else fade.value }) {
            Caption(data, width, title, ink)
        }
    }
}

// Protect the third line above the sun and the last few words just to the left of the fin.
private fun Modifier.shade(sunset: Boolean) = graphicsLayer {
    compositingStrategy = CompositingStrategy.Offscreen
}.drawWithCache {
    val shade = Color.Black.copy(alpha = if (sunset) 0.58f else 0.08f)
    val horizontal = if (sunset) Brush.horizontalGradient(0.29f to shade, 0.46f to Color.Transparent)
    else Brush.horizontalGradient(0.30f to Color.Transparent, 0.47f to shade, 0.56f to shade, 0.58f to Color.Transparent)
    val mask = if (sunset) Brush.verticalGradient(
        0.28f to Color.Transparent, 0.54f to Color.Black, 0.88f to Color.Black, 0.98f to Color.Transparent,
    ) else Brush.verticalGradient(
        0.26f to Color.Transparent, 0.34f to Color.Black, 0.42f to Color.Black, 0.44f to Color.Transparent,
    )
    onDrawBehind {
        drawRect(horizontal)
        drawRect(mask, blendMode = BlendMode.DstIn)
    }
}

@Composable
private fun Caption(data: SharePageData, width: Dp, title: String, ink: Color) {
    val narrow = width < 400.dp
    val english = !YuyuStrings.isChinese()
    val sky = data.plan.scene == Scene.Public
    val code = data.plan.scene == Scene.Code
    val left = if (narrow) 20.dp else 24.dp
    val top = if (narrow) 62.dp else 66.dp
    val scale = LocalDensity.current.fontScale.coerceAtMost(1.25f)
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val size = when {
        english -> if (sky) 23 else 26
        narrow -> if (sky) 21 else 23
        else -> 27
    }
    val available = width * 0.294f - top
    val line = (if (english) 33 else if (narrow) 30 else 35).dp * scale
    val subtitleLine = (if (narrow) 19 else 20).dp * scale
    val gap = (if (narrow) 4 else 6).dp
    val codeFit = ((width * 0.46f - top - gap) / (line * 2 + subtitleLine * data.plan.sub.size))
        .coerceIn(0.6f, 1f)
    val titleHeight = when {
        sky -> minOf(line, available * 0.60f)
        code -> line * codeFit
        else -> line
    }.coerceAtLeast(15.dp)
    val spacing = if (sky) (available - titleHeight - subtitleLine).coerceIn(1.dp, gap) else gap
    val rowHeight = when {
        sky -> minOf(subtitleLine, available - titleHeight - spacing)
        code -> subtitleLine * codeFit
        else -> subtitleLine
    }.coerceAtLeast(12.dp)
    val titleWidth = width * 0.61f - if (sky) left else 0.dp
    val rowWidth = width * (if (sky) 0.56f else if (code) 0.38f else 0.54f) - left
    fun measured(text: String, style: TextStyle) = with(density) {
        measurer.measure(text, style, softWrap = false).size.width.toDp()
    }
    fun style(base: TextStyle, desired: Dp, height: Dp) = with(density) {
        base.copy(fontSize = minOf(desired, height * 0.8f).toSp(), lineHeight = height.toSp())
    }
    val headingStyle = style(YuyuType.navTitle.copy(fontWeight = FontWeight.Bold), size.dp * scale, titleHeight)
    val ratio = (titleWidth / maxOf(1.dp, measured(title, headingStyle))).coerceAtMost(1f)
    val body = style(YuyuType.body, (if (narrow) 13.5 else 14.5).dp * scale, rowHeight)
    Column(Modifier.padding(start = left, top = top)) {
        Text(
            title, Modifier.semantics { heading() }, color = ink, softWrap = false,
            style = headingStyle.copy(fontSize = headingStyle.fontSize * ratio),
        )
        Spacer(Modifier.height(spacing))
        data.plan.sub.forEach { row ->
            val words = row.map { data.subtitle(it) }
            val eye = Sub.Watching in row
            val fixed = (row.size - 1) * 6 + if (eye) 20 else 0
            val room = (rowWidth - fixed.dp).coerceAtLeast(1.dp)
            fun length(values: List<String>) = values.fold(0.dp) { acc, value -> acc + measured(value, body) }
            val fitted = if ((sky || code) && length(words) > room) row.map { data.subtitle(it, true) } else words
            val compressed = (room / maxOf(1.dp, length(fitted))).coerceAtMost(1f)
            val fit = sky || code || compressed >= 0.8f
            val textStyle = if (fit) body.copy(fontSize = body.fontSize * compressed) else body
            Row(
                Modifier.width(rowWidth).clearAndSetSemantics { contentDescription = words.joinToString(", ") },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                fitted.forEachIndexed { index, value ->
                    if (index > 0) Spacer(Modifier.width(6.dp))
                    if (row[index] == Sub.Watching) {
                        YuyuIconView(YuyuIcon.Eye, size = minOf(rowHeight, 16.dp), tint = ink)
                        Spacer(Modifier.width(4.dp))
                    }
                    Text(value, style = textStyle, color = ink, softWrap = !fit)
                }
            }
        }
    }
}
