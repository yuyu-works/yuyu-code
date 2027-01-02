package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.kit.model.HomeListItem
import com.anzhiyu.yuyucode.kit.model.HomeListKind
import com.anzhiyu.yuyucode.kit.model.HomeListPlan
import com.anzhiyu.yuyucode.kit.model.HomeListState
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.chatCursor
import com.anzhiyu.yuyucode.kit.model.computeHomeRowStepAvailability
import com.anzhiyu.yuyucode.kit.model.homeListPlan
import com.anzhiyu.yuyucode.kit.model.orderHomeCards
import com.anzhiyu.yuyucode.kit.model.stepHomeRowOrder

internal data class CardList(
    val ordered: List<HomeListItem>,
    val allKeys: List<String>,
    val byKey: Map<String, CardHomeRow>,
    val plan: HomeListPlan,
    val totalRows: Int,
)

private fun CardHomeRow.item() = HomeListItem(
    key,
    when {
        waiting > 0 -> HomeListState.WAIT
        running > 0 -> HomeListState.RUN
        fresh -> HomeListState.NEW
        else -> HomeListState.READ
    },
    running = running,
    waiting = waiting,
)

internal fun CardHomeSection.plan(limits: HomeListLimits, previous: Map<String, Int>): CardList {
    val main = if (bot != null) rows.firstOrNull()?.key else null
    val sort = project?.let { item ->
        if (item.project == null) item.hostState.noProject?.sessionSort else item.project.sessionSort
    }
    val ordered = orderHomeCards(
        rows.map { it.item() }, main, previous, sort,
        follows = if (sort == SessionSort.CUSTOM) emptyMap() else runsBelowTheirSource(),
        manualOrder = manualOrder,
    )
    // Bot total comes from chatPage.open.total (may exceed loaded rows); projects count one per row.
    val totalRows = if (bot != null && !filtered) maxOf(count, ordered.size) else ordered.size
    return CardList(
        ordered = ordered,
        allKeys = ordered.map { it.id },
        byKey = rows.associateBy { it.key },
        plan = homeListPlan(
            kind = if (bot == null) HomeListKind.PROJECT else HomeListKind.BOT,
            items = ordered,
            max = limits.max,
            short = limits.short,
            total = totalRows,
        ),
        totalRows = totalRows,
    )
}

/** The row of each running workflow, with the row of the conversation it came from. */
private fun CardHomeSection.runsBelowTheirSource(): Map<String, String> {
    val sources = rows.filter { it.node.session != null }.associate { it.node.parentId to it.key }
    return buildMap {
        for (row in rows) {
            val run = row.node.task?.takeIf { it.isActiveWorkflowTask && !it.isPinned } ?: continue
            sources[run.from?.sessionId]?.let { put(row.key, it) }
        }
    }
}

internal fun CardList.visibleRowKeys(
    sectionKey: String,
    folds: Map<String, Boolean>,
    showAll: Map<String, Boolean>,
): List<String> {
    if (showAll[sectionKey] == true) return allKeys
    val short = plan.canShorten && folds["card-short:$sectionKey"] == true
    return if (short) plan.short.orEmpty() else plan.full
}

@Composable
internal fun rememberCardLists(sections: List<CardHomeSection>): Map<String, CardList> {
    val limits = rememberHomeListLimits()
    val previous = remember { mutableMapOf<String, Map<String, Int>>() }
    val lists = remember(sections, limits) {
        sections.associate { it.key to it.plan(limits, previous[it.key].orEmpty()) }
    }
    val ranks = remember(lists) {
        lists.mapValues { (_, list) -> list.ordered.mapIndexed { index, row -> row.id to index }.toMap() }
    }
    SideEffect {
        previous.clear()
        previous.putAll(ranks)
    }
    return lists
}

/**
 * Resolves the exact row keys drawn for a project or Bot section:
 * - For a Bot section, pins [mainChatKey] first and applies live drag ordering only to the
 *   remaining chats so the main chat never drops to the bottom mid-drag.
 * - While a row in [rowGroupKey] is actively being dragged, keeps it in the list (if still present
 *   in [existingKeys]) even if another row became active and bumped it past the top-N slice.
 */
internal fun resolveDisplayHomeRows(
    baseRows: List<String>,
    existingKeys: Set<String>,
    mainChatKey: String?,
    rowGroupKey: String,
    reorder: VerticalDragReorderState,
): List<String> {
    val draggingInGroup = reorder.activeGroupKey == rowGroupKey
    val draggedKey = if (draggingInGroup) reorder.draggingItemKey else null
    val retainedBase = if (draggedKey != null && draggedKey !in baseRows && draggedKey in existingKeys) {
        baseRows + draggedKey
    } else {
        baseRows
    }
    if (!draggingInGroup) return retainedBase
    if (mainChatKey != null && mainChatKey in retainedBase) {
        val rest = retainedBase.filter { it != mainChatKey }
        return listOf(mainChatKey) + reorder.orderedForGroup(rowGroupKey, rest) { it }
    }
    return reorder.orderedForGroup(rowGroupKey, retainedBase) { it }
}

internal fun LazyListScope.cardList(section: CardHomeSection, state: CardHomeState, reveal: CardReveal?) {
    val list = state.lists.getValue(section.key)
    val plan = list.plan
    val shortKey = "card-short:${section.key}"
    val showAll = state.showAll[section.key] == true
    val short = !showAll && plan.canShorten && state.folds[shortKey] == true
    val visible = when {
        showAll -> list.allKeys
        short -> plan.short.orEmpty()
        else -> plan.full
    }
    val stack = when {
        showAll -> null
        short -> plan.shortStack
        else -> plan.fullStack
    }
    val remaining = (list.totalRows - visible.size).coerceAtLeast(0)
    val showingExtra = showAll && list.allKeys.size > plan.full.size
    val loadingMore = section.bot != null && state.botPaging.isLoading(section.key)
    val hasPrimaryTail = remaining > 0 || loadingMore || showingExtra || (!showAll && plan.canShorten)
    val hasDispatched = section.bot != null && section.dispatched.isNotEmpty()
    val hasAnyTail = hasPrimaryTail || hasDispatched

    val baseRows = if (reveal != null && !reveal.opening && reveal.exitingRows != null) {
        reveal.exitingRows.filter { it in list.byKey }
    } else {
        visible
    }
    val rowGroupKey = "rows:${section.key}"
    val botItem = section.bot
    val projectItem = section.project
    val mainChatKey = if (botItem != null) {
        botItem.bot.defaultChat?.id?.let { "chat:${botItem.key}/$it" } ?: list.allKeys.firstOrNull()
    } else null
    val rows = resolveDisplayHomeRows(
        baseRows = baseRows,
        existingKeys = list.byKey.keys,
        mainChatKey = mainChatKey,
        rowGroupKey = rowGroupKey,
        reorder = state.reorder,
    )
    val groupDragEnabled = when {
        projectItem != null -> canDragProjectSessions(section)
        botItem != null -> canDragBotChats(section)
        else -> false
    }
    val draggableKeys = when {
        !groupDragEnabled -> emptyList()
        botItem != null -> rows.filter { it != mainChatKey }
        else -> rows
    }
    val draggableKeySet = if (draggableKeys.isEmpty()) emptySet() else draggableKeys.toHashSet()
    val onRowCommit: (Int, Int, List<String>, List<String>) -> Unit = { fromIdx, toIdx, initialKeys, finalKeys ->
        val liveSection = state.live.sections[section.key]
        val liveList = state.live.lists[section.key]
        if (liveSection != null && liveList != null) {
            if (liveSection.project != null) {
                state.app.launchPersistentAction {
                    commitProjectSessionReorder(
                        app = state.app,
                        section = liveSection,
                        list = liveList,
                        fromIndex = fromIdx,
                        toIndex = toIdx,
                        initialKeys = initialKeys,
                        finalKeys = finalKeys,
                    )
                }
            } else if (liveSection.bot != null) {
                val targetBot = liveSection.bot
                commitBotChatReorder(
                    section = liveSection,
                    list = liveList,
                    fromIndex = fromIdx,
                    toIndex = toIdx,
                    initialKeys = initialKeys,
                    finalKeys = finalKeys,
                    currentOrder = state.live.botChatOrders[targetBot.key],
                    onSaveOrder = { nextOrder -> state.app.setBotChatOrder(targetBot.host.id, targetBot.bot.id, nextOrder) },
                )
            }
        }
    }

    val followsByKey = if (groupDragEnabled && projectItem != null) projectFollowsByKey(section) else emptyMap()
    val stepAvailability = if (groupDragEnabled && draggableKeys.size > 1) {
        computeHomeRowStepAvailability(draggableKeys, followsByKey)
    } else null
    val lastRowIndex = rows.lastIndex
    rows.forEachIndexed { idx, key ->
        val animIdx = reveal?.indexOf(key)
        val clip = if (reveal != null && animIdx != null && reveal.animatedCount > 0) {
            reveal.row(animIdx, reveal.animatedCount)
        } else Modifier
        // Lift the tail line 5dp closer to the last card (3dp instead of 8dp gap).
        val bottom = if (hasAnyTail && idx == lastRowIndex) 3.dp else 8.dp
        val rowDraggable = groupDragEnabled && draggableKeys.size > 1 && key in draggableKeySet
        val dragSpec = CardRowDragSpec(
            groupKey = rowGroupKey,
            groupItemKeys = draggableKeys,
            dragEnabled = rowDraggable,
            canMoveUp = rowDraggable && stepAvailability?.canMoveUp(key) == true,
            canMoveDown = rowDraggable && stepAvailability?.canMoveDown(key) == true,
            onCommit = onRowCommit,
            onAccessibilityStep = { delta ->
                val cur = draggableKeys.indexOf(key)
                val next = stepHomeRowOrder(draggableKeys, followsByKey, key, delta)
                if (cur in draggableKeys.indices && next != null) {
                    val target = next.indexOf(key)
                    if (target in next.indices) onRowCommit(cur, target, draggableKeys, next)
                }
            },
        )
        cardRow(list.byKey.getValue(key), state, reveal = clip, bottomPadding = bottom, dragSpec = dragSpec)
    }

    val tailClip = if (reveal != null && reveal.animateTail) reveal.row(0, 1, tail = true) else Modifier

    if (hasPrimaryTail) {
        val toggleShorten: (() -> Unit)? = if (!showAll && plan.canShorten) ({
            val fixed = plan.short.orEmpty().toSet()
            val delta = plan.full.filterNot { it in fixed }
            state.motion.change(
                key = section.key,
                opening = short,
                visibleCount = visible.size,
                fixedKeys = fixed,
                animatedKeys = delta,
                animateTail = false,
                exitingRows = if (!short) plan.full else null,
            ) {
                state.app.setHomeFolds(mapOf(section.key to true, shortKey to !short))
            }
        }) else null

        val onShowMoreOrLess: (() -> Unit)? = when {
            remaining > 0 || loadingMore -> ({
                val hasUnloaded = botItem != null && !section.filtered && botItem.bot.chatCursor(archived = false) != null
                val localAdded = if (showAll) emptyList() else list.allKeys.filterNot { it in visible.toHashSet() }
                if (localAdded.isNotEmpty()) {
                    state.motion.change(
                        key = section.key,
                        opening = true,
                        visibleCount = visible.size,
                        fixedKeys = visible.toSet(),
                        animatedKeys = localAdded,
                        animateTail = false,
                    ) {
                        state.showAll[section.key] = true
                        if (short) state.app.setHomeFold(shortKey, false)
                    }
                    if (hasUnloaded) {
                        val targetBot = botItem!!
                        state.botPaging.loadRemaining(
                            sectionKey = section.key,
                            host = targetBot.host,
                            bot = targetBot.bot,
                            connectionEpoch = targetBot.hostState.connectionEpoch,
                        )
                    }
                } else if (hasUnloaded) {
                    val targetBot = botItem!!
                    if (targetBot.host.isOnline) {
                        state.showAll[section.key] = true
                        if (short) state.app.setHomeFold(shortKey, false)
                    }
                    state.botPaging.loadRemaining(
                        sectionKey = section.key,
                        host = targetBot.host,
                        bot = targetBot.bot,
                        connectionEpoch = targetBot.hostState.connectionEpoch,
                    )
                } else {
                    state.showAll[section.key] = true
                    if (short) state.app.setHomeFold(shortKey, false)
                }
            })
            showingExtra -> ({
                state.botPaging.cancel(section.key)
                val fixed = plan.full.toSet()
                val exiting = list.allKeys.filterNot { it in fixed }
                state.motion.change(
                    key = section.key,
                    opening = false,
                    visibleCount = visible.size,
                    fixedKeys = fixed,
                    animatedKeys = exiting,
                    animateTail = false,
                    exitingRows = list.allKeys,
                ) {
                    state.showAll.remove(section.key)
                    state.app.setHomeFold(shortKey, false)
                }
            })
            else -> null
        }

        val status = stack?.let { homeTailStatus(it.waiting, it.running, it.fresh) }
        val allSpoken = when {
            projectItem != null -> YuyuStrings.tf("All ^[%lld session](inflect: true)", section.count)
            else -> YuyuStrings.tf("All ^[%lld chat](inflect: true)", section.count)
        }
        val onOpenAll: () -> Unit = {
            when {
                projectItem != null -> state.actions.openProject(projectItem)
                botItem != null -> state.actions.navigate(AppRoute.BotPage(botItem.host.id, botItem.bot.id))
            }
        }

        item("tail:${section.key}", contentType = "tail") {
            HomeMoreTailRow(
                more = remaining,
                expandedAll = showingExtra,
                loading = loadingMore,
                status = status,
                allSpokenLabel = allSpoken,
                shortened = short,
                onPrimaryClick = onShowMoreOrLess,
                onOpenAll = onOpenAll,
                onToggleShorten = toggleShorten,
                modifier = cardPlacement(state)
                    .then(tailClip)
                    .padding(bottom = if (hasDispatched) 0.dp else 4.dp),
            )
        }
    }

    if (hasDispatched) {
        val targetBot = botItem!!
        val dispatchedStatus = homeTailStatus(
            waiting = section.dispatched.sumOf { it.waiting },
            running = section.dispatched.sumOf { it.running },
            fresh = section.dispatched.count { it.priority == 2 },
        )
        item("dispatched:${section.key}", contentType = "tail-dispatched") {
            HomeDispatchedTailRow(
                count = section.dispatched.size,
                status = dispatchedStatus,
                onClick = { state.actions.navigate(AppRoute.BotWorkRecord(targetBot.host.id, targetBot.bot.id)) },
                modifier = cardPlacement(state).then(tailClip).padding(bottom = 4.dp),
            )
        }
    }
}
