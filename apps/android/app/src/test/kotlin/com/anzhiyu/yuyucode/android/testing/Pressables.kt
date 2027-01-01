package com.anzhiyu.yuyucode.android.testing

import android.view.View
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.core.view.allViews

/** What can be pressed in this window, as accessibility services see it. */
internal fun View.pressables(): List<SemanticsNode> {
    fun walk(node: SemanticsNode): List<SemanticsNode> {
        val own = if (node.config.getOrNull(SemanticsActions.OnClick) != null) listOf(node) else emptyList()
        return own + node.children.flatMap { walk(it) }
    }
    return allViews.toList().filterIsInstance<RootForTest>().flatMap { walk(it.semanticsOwner.rootSemanticsNode) }
}

/** The text and the descriptions this node is read with. */
internal fun SemanticsNode.words(): List<String> =
    config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
        config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

internal fun SemanticsNode.press() {
    checkNotNull(config[SemanticsActions.OnClick].action).invoke()
}
