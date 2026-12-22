package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.ToolEntry

/** Whether it is a request for access and nothing else, by the options Codex gives one. */
val PendingPermission.asksForAccess: Boolean get() = false

/**
 * Whether it asks to use something its title and command don't name, such as the network or a
 * folder: it can only be allowed where [askedAccess] is shown.
 */
val ToolEntry.asksForAccess: Boolean get() = false

/** What it asks to use, a line each. */
val ToolEntry.askedAccess: List<String> get() = emptyList()
