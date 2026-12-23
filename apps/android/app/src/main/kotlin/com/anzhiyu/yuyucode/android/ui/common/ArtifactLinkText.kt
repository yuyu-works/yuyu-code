package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.em
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView

/** The paired computers, which know the titles of the artifacts that a reply links to. */
internal val LocalArtifactHosts = compositionLocalOf<List<HostModel>> { emptyList() }

private const val ARTIFACT_ICON = "artifact-icon"

/** Keeps the icon on the line of the name after it. */
private const val NARROW_NO_BREAK_SPACE = "\u202F"

private fun unnamedArtifactIds(nodes: List<InlineMdNode>): Set<String> = nodes.flatMapTo(LinkedHashSet()) { node ->
    when (node) {
        is InlineMdNode.Link -> setOfNotNull(node.artifactId.takeIf { node.isUnnamedArtifact })
        is InlineMdNode.Bold -> unnamedArtifactIds(node.children)
        is InlineMdNode.Italic -> unnamedArtifactIds(node.children)
        is InlineMdNode.Strike -> unnamedArtifactIds(node.children)
        else -> emptySet()
    }
}

/** The titles that the links in [nodes] need, by the artifact's id, as far as a computer has told them. */
@Composable
internal fun artifactTitlesFor(nodes: List<InlineMdNode>): Map<String, String> {
    val ids = remember(nodes) { unnamedArtifactIds(nodes) }
    if (ids.isEmpty()) return emptyMap()
    val found = HashMap<String, String>()
    for (host in LocalArtifactHosts.current) {
        key(host) {
            DisposableEffect(host) {
                host.artifactTitles.show()
                onDispose { host.artifactTitles.hide() }
            }
            val titles by host.artifactTitles.titles.collectAsState()
            for (id in ids) titles[id]?.let { found[id] = it }
        }
    }
    return found
}

/** What a link reads as: its own name, or the title of the artifact it has only the address of. */
internal fun linkText(link: InlineMdNode.Link, artifactTitles: Map<String, String>): String {
    if (!link.isUnnamedArtifact) return link.label
    return artifactTitles[link.artifactId]?.takeIf { it.isNotBlank() }
        ?: if (YuyuStrings.isChinese()) "产物" else "Artifact"
}

/** Appends a link's text underlined, after an icon when it leads to an artifact; see [artifactIconContent]. */
internal fun AnnotatedString.Builder.appendLinkText(link: InlineMdNode.Link, artifactTitles: Map<String, String>) {
    if (link.artifactId != null) {
        appendInlineContent(ARTIFACT_ICON, NARROW_NO_BREAK_SPACE)
        append(NARROW_NO_BREAK_SPACE)
    }
    withStyle(SpanStyle(textDecoration = TextDecoration.Underline)) { append(linkText(link, artifactTitles)) }
}

/** The inline content that a text with [appendLinkText] needs to draw the icons. */
@Composable
internal fun artifactIconContent(tint: Color): Map<String, InlineTextContent> = remember(tint) {
    val size = Placeholder(0.92.em, 0.92.em, PlaceholderVerticalAlign.TextCenter)
    mapOf(
        ARTIFACT_ICON to InlineTextContent(size) {
            YuyuIconView(icon = YuyuIcon.Doc, modifier = Modifier.fillMaxSize(), tint = tint)
        },
    )
}
