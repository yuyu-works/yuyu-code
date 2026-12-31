package com.anzhiyu.yuyucode.kit.model

/** The caller supplies the existing project order or the Bot's chat order. */
data class SessionListEntry<T>(
    val item: T,
    val group: ProjectSessionGroup.Kind,
    val waiting: Boolean,
    val running: Boolean,
    val main: Boolean = false,
    val project: String? = null,
)

sealed interface SessionListSection {
    data object Main : SessionListSection
    data object Waiting : SessionListSection
    data object Running : SessionListSection
    data class Group(val kind: ProjectSessionGroup.Kind) : SessionListSection
    data class Project(val key: String) : SessionListSection
}

/** Each entry belongs to exactly one section. Only older dispatched work supplies a project key. */
fun <T> sessionListSections(entries: List<SessionListEntry<T>>): Map<SessionListSection, List<T>> {
    val sections = linkedMapOf<SessionListSection, MutableList<T>>()
    for (entry in entries) {
        val key = when {
            entry.main -> SessionListSection.Main
            entry.waiting -> SessionListSection.Waiting
            entry.running -> SessionListSection.Running
            entry.project != null && entry.group != ProjectSessionGroup.Kind.Today ->
                SessionListSection.Project(entry.project)
            else -> SessionListSection.Group(entry.group)
        }
        sections.getOrPut(key) { mutableListOf() }.add(entry.item)
    }
    return buildMap {
        for (key in listOf(
            SessionListSection.Main,
            SessionListSection.Waiting,
            SessionListSection.Running,
            SessionListSection.Group(ProjectSessionGroup.Kind.Pinned),
            SessionListSection.Group(ProjectSessionGroup.Kind.Today),
        )) {
            sections.remove(key)?.let { put(key, it) }
        }
        putAll(sections)
    }
}

/** A batch stays in one section. Active headers count matching sessions, dates count the whole batch. */
fun <T> sessionSectionCount(
    section: SessionListSection,
    items: List<T>,
    batchStates: (T) -> List<HomeListState> = { emptyList() },
): Int = items.sumOf { item ->
    val states = batchStates(item)
    when {
        states.isEmpty() -> 1
        section == SessionListSection.Waiting -> states.count { it == HomeListState.WAIT }
        section == SessionListSection.Running -> states.count { it == HomeListState.RUN }
        else -> states.size
    }
}

/** Whether [this] section starts folded unless expanded or searching. */
val SessionListSection.isFoldable: Boolean
    get() = when (this) {
        is SessionListSection.Project -> true
        is SessionListSection.Group ->
            kind == ProjectSessionGroup.Kind.ThisWeek || kind is ProjectSessionGroup.Kind.Month
        else -> false
    }

/**
 * Picks at most one folded section to open by default when a list first gets content.
 *
 * Returns null when the list is empty, when any non-foldable section is already visible, or when
 * two or more project sections exist. Otherwise returns the single project section or the first
 * folded date section in display order.
 */
fun defaultExpandedSection(sections: List<SessionListSection>): SessionListSection? {
    if (sections.isEmpty()) return null
    if (sections.any { !it.isFoldable }) return null
    if (sections.any { it is SessionListSection.Project }) {
        return sections.singleOrNull()
    }
    return sections.first()
}
