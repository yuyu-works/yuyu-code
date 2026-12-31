package com.anzhiyu.yuyucode.kit.model

/** Structured security and change summary between an active workflow and a staged newer version. */
data class WorkflowVersionDiff(
    val hasBaseline: Boolean,
    val metaChanged: List<String>,
    val stepsAdded: List<AddedStep>,
    val stepsRemoved: List<RemovedStep>,
    val stepsModified: List<ModifiedStep>,
    val toolsAddedMcp: List<String>,
    val toolsAddedSkills: List<String>,
    val promptChanged: Boolean,
    val reviewGateRemoved: Boolean,
    val remoteHostChanged: Boolean,
    /** Step IDs in the candidate version that pause for the user (`by == YOU` or `youReview`). */
    val confirmationStepIds: List<String>,
    val pinsKept: List<String>,
    val pinsDropped: List<String>,
) {
    enum class StepChangeKind(val wireName: String) {
        NAME("name"),
        PROMPT("prompt"),
        MODE("mode"),
        OUTPUT("output"),
        BY("by"),
        HAND_IN("hand_in"),
        YOU_REVIEW("you_review"),
        INTERACTIVE("interactive"),
        OUTCOMES("outcomes"),
        TOOLS("tools"),
        ROLE("role"),
        HOST("host"),
        PROJECT("project"),
        PERMISSION("permission"),
        ALLOWED_PATHS("allowed_paths"),
        REVIEW_OF("review_of"),
        HINT("hint"),
    }

    data class AddedStep(
        val id: String,
        val name: String,
        val by: StepBy,
        val youReview: Boolean,
        val mcp: List<String>,
        val skills: List<String>,
        val host: String?,
        val hasPrompt: Boolean,
    )

    data class RemovedStep(
        val id: String,
        val name: String,
        val hadReviewGate: Boolean,
    )

    data class ModifiedStep(
        val id: String,
        val name: String,
        val changes: List<StepChangeKind>,
        val addedMcp: List<String>,
        val removedMcp: List<String>,
        val addedSkills: List<String>,
        val removedSkills: List<String>,
        val reviewGateRemoved: Boolean,
        val reviewGateAdded: Boolean,
        val hostChanged: Boolean,
    )

    val hasStepsDelta: Boolean
        get() = stepsAdded.isNotEmpty() || stepsRemoved.isNotEmpty() || stepsModified.isNotEmpty()

    val hasAddedTools: Boolean
        get() = toolsAddedMcp.isNotEmpty() || toolsAddedSkills.isNotEmpty()

    companion object {
        fun compute(
            current: Workflow?,
            next: Workflow,
            pins: Map<String, StepPick> = emptyMap(),
        ): WorkflowVersionDiff {
            val validAgentSteps = next.steps.filter { it.by == StepBy.AGENT }.mapTo(HashSet()) { it.id }
            val pinsKept = ArrayList<String>()
            val pinsDropped = ArrayList<String>()
            for (stepId in pins.keys.sorted()) {
                if (stepId in validAgentSteps) pinsKept.add(stepId) else pinsDropped.add(stepId)
            }

            val confirmationStepIds = next.steps
                .filter { it.by == StepBy.YOU || it.youReview }
                .map { it.id }
            val (nextMcp, nextSkills) = collectTools(next)

            if (current == null) {
                return WorkflowVersionDiff(
                    hasBaseline = false,
                    metaChanged = emptyList(),
                    stepsAdded = emptyList(),
                    stepsRemoved = emptyList(),
                    stepsModified = emptyList(),
                    toolsAddedMcp = nextMcp,
                    toolsAddedSkills = nextSkills,
                    promptChanged = false,
                    reviewGateRemoved = false,
                    remoteHostChanged = false,
                    confirmationStepIds = confirmationStepIds,
                    pinsKept = pinsKept,
                    pinsDropped = pinsDropped,
                )
            }

            val metaChanged = ArrayList<String>()
            if (current.name != next.name) metaChanged.add("name")
            if (current.description.trim() != next.description.trim()) metaChanged.add("description")
            if (current.sendBackLimit != next.sendBackLimit) metaChanged.add("send_back_limit")
            if ((current.parallel ?: 3) != (next.parallel ?: 3)) metaChanged.add("parallel")
            if (current.maxRounds != next.maxRounds) metaChanged.add("max_rounds")
            if (current.maxDurationMinutes != next.maxDurationMinutes) metaChanged.add("max_duration_minutes")

            val prevById = LinkedHashMap<String, WorkflowStep>(current.steps.size)
            for (step in current.steps) prevById.putIfAbsent(step.id, step)
            val nextById = LinkedHashMap<String, WorkflowStep>(next.steps.size)
            for (step in next.steps) nextById.putIfAbsent(step.id, step)

            val stepsAdded = ArrayList<AddedStep>()
            val stepsModified = ArrayList<ModifiedStep>()
            for (step in next.steps) {
                val oldStep = prevById[step.id]
                if (oldStep == null) {
                    stepsAdded.add(
                        AddedStep(
                            id = step.id,
                            name = step.name,
                            by = step.by,
                            youReview = step.youReview,
                            mcp = step.tools.mcp,
                            skills = step.tools.skills,
                            host = normalizedHost(step.host),
                            hasPrompt = step.prompt.trim().isNotEmpty(),
                        ),
                    )
                } else {
                    diffStep(oldStep, step)?.let { stepsModified.add(it) }
                }
            }

            val stepsRemoved = ArrayList<RemovedStep>()
            val seenRemovedIds = HashSet<String>()
            for (oldStep in current.steps) {
                if (oldStep.id !in nextById && seenRemovedIds.add(oldStep.id)) {
                    stepsRemoved.add(
                        RemovedStep(
                            id = oldStep.id,
                            name = oldStep.name,
                            hadReviewGate = oldStep.by == StepBy.YOU || oldStep.youReview,
                        ),
                    )
                }
            }

            val (prevMcp, prevSkills) = collectTools(current)
            val toolsAddedMcp = setDiff(nextMcp, prevMcp)
            val toolsAddedSkills = setDiff(nextSkills, prevSkills)

            val promptChanged = stepsModified.any { StepChangeKind.PROMPT in it.changes } ||
                stepsAdded.any { it.hasPrompt }
            val reviewGateRemoved = stepsModified.any { it.reviewGateRemoved } ||
                stepsRemoved.any { it.hadReviewGate }
            val remoteHostChanged = stepsAdded.any { it.host != null } ||
                stepsModified.any { it.hostChanged }

            return WorkflowVersionDiff(
                hasBaseline = true,
                metaChanged = metaChanged,
                stepsAdded = stepsAdded,
                stepsRemoved = stepsRemoved,
                stepsModified = stepsModified,
                toolsAddedMcp = toolsAddedMcp,
                toolsAddedSkills = toolsAddedSkills,
                promptChanged = promptChanged,
                reviewGateRemoved = reviewGateRemoved,
                remoteHostChanged = remoteHostChanged,
                confirmationStepIds = confirmationStepIds,
                pinsKept = pinsKept,
                pinsDropped = pinsDropped,
            )
        }

        fun normalizedHost(host: String?): String? {
            val trimmed = host?.trim().orEmpty()
            val lower = trimmed.lowercase()
            if (lower.isEmpty() || lower == "local" || lower == "self" || lower == "this") return null
            return trimmed
        }

        private fun setDiff(next: List<String>, prev: List<String>): List<String> {
            val prevSet = prev.toHashSet()
            return next.filter { it !in prevSet }.distinct().sorted()
        }

        private fun collectTools(workflow: Workflow): Pair<List<String>, List<String>> {
            val mcp = LinkedHashSet<String>()
            val skills = LinkedHashSet<String>()
            for (step in workflow.steps) {
                mcp.addAll(step.tools.mcp)
                skills.addAll(step.tools.skills)
            }
            return mcp.sorted() to skills.sorted()
        }

        private fun diffStep(prev: WorkflowStep, next: WorkflowStep): ModifiedStep? {
            val changes = ArrayList<StepChangeKind>()
            if (prev.name != next.name) changes.add(StepChangeKind.NAME)
            if (prev.prompt.trim() != next.prompt.trim()) changes.add(StepChangeKind.PROMPT)
            if ((prev.mode ?: "") != (next.mode ?: "")) changes.add(StepChangeKind.MODE)
            if ((prev.output ?: "") != (next.output ?: "")) changes.add(StepChangeKind.OUTPUT)
            if (prev.by != next.by) changes.add(StepChangeKind.BY)
            if (prev.handIn != next.handIn) changes.add(StepChangeKind.HAND_IN)
            if (prev.youReview != next.youReview) changes.add(StepChangeKind.YOU_REVIEW)
            if ((prev.interactive ?: false) != (next.interactive ?: false)) changes.add(StepChangeKind.INTERACTIVE)
            if (prev.outcomes != next.outcomes) changes.add(StepChangeKind.OUTCOMES)

            val addedMcp = setDiff(next.tools.mcp, prev.tools.mcp)
            val removedMcp = setDiff(prev.tools.mcp, next.tools.mcp)
            val addedSkills = setDiff(next.tools.skills, prev.tools.skills)
            val removedSkills = setDiff(prev.tools.skills, next.tools.skills)
            if (addedMcp.isNotEmpty() || removedMcp.isNotEmpty() || addedSkills.isNotEmpty() || removedSkills.isNotEmpty()) {
                changes.add(StepChangeKind.TOOLS)
            }

            if ((prev.role ?: "") != (next.role ?: "")) changes.add(StepChangeKind.ROLE)
            val hostChanged = normalizedHost(prev.host) != normalizedHost(next.host)
            if (hostChanged) changes.add(StepChangeKind.HOST)
            if ((prev.project ?: "") != (next.project ?: "")) changes.add(StepChangeKind.PROJECT)
            if ((prev.permission ?: "") != (next.permission ?: "")) changes.add(StepChangeKind.PERMISSION)
            if (prev.allowedPaths.orEmpty().toSet() != next.allowedPaths.orEmpty().toSet()) {
                changes.add(StepChangeKind.ALLOWED_PATHS)
            }
            if (prev.reviewOf.toSet() != next.reviewOf.toSet()) changes.add(StepChangeKind.REVIEW_OF)
            if (prev.hint.orEmpty().trim() != next.hint.orEmpty().trim()) changes.add(StepChangeKind.HINT)

            if (changes.isEmpty()) return null
            val prevGate = prev.by == StepBy.YOU || prev.youReview
            val nextGate = next.by == StepBy.YOU || next.youReview
            return ModifiedStep(
                id = next.id,
                name = next.name,
                changes = changes,
                addedMcp = addedMcp,
                removedMcp = removedMcp,
                addedSkills = addedSkills,
                removedSkills = removedSkills,
                reviewGateRemoved = prevGate && !nextGate,
                reviewGateAdded = !prevGate && nextGate,
                hostChanged = hostChanged,
            )
        }
    }
}

/** Strict gating and copy selection for reviewing a staged workflow version without mixing hashes. */
object WorkflowVersionReviewPolicy {
    sealed class BannerKind {
        data object Edited : BannerKind()
        data object MayEdited : BannerKind()
        data class Named(val version: String) : BannerKind()
        data object Unnamed : BannerKind()
    }

    enum class EditNoteKind {
        COPY_KEPT_UNDOABLE,
        REPLACES_EDITS,
        MAY_REPLACE_EDITS,
        NONE,
    }

    data class Decision(
        val matchedPending: PendingWorkflowRead?,
        val changedWhileOpening: Boolean,
        val unreadable: Boolean,
        val incomplete: Boolean = false,
        val problems: List<WorkflowProblem>,
        val choosesVersion: Boolean,
        val canApprove: Boolean,
        val canKeepMine: Boolean,
        val approveHash: String?,
        val keepMineHash: String?,
    )

    fun bannerKind(pending: WorkflowEntry.PendingVersion): BannerKind {
        if (pending.choosesVersion) {
            return if (pending.edited == true) BannerKind.Edited else BannerKind.MayEdited
        }
        val version = pending.version?.trim().orEmpty()
        return if (version.isEmpty()) BannerKind.Unnamed else BannerKind.Named(version)
    }

    fun bannerKind(pending: PendingWorkflowRead): BannerKind {
        if (pending.choosesVersion) {
            return if (pending.edited == true) BannerKind.Edited else BannerKind.MayEdited
        }
        val version = pending.version?.trim().orEmpty()
        return if (version.isEmpty()) BannerKind.Unnamed else BannerKind.Named(version)
    }

    fun editNoteKind(pending: PendingWorkflowRead): EditNoteKind = when {
        pending.choosesVersion -> EditNoteKind.COPY_KEPT_UNDOABLE
        pending.edited == true -> EditNoteKind.REPLACES_EDITS
        pending.edited == null -> EditNoteKind.MAY_REPLACE_EDITS
        else -> EditNoteKind.NONE
    }

    /** Evaluates what actions are permitted in the version comparison sheet for a single read. */
    fun evaluate(
        expectedHash: String,
        file: WorkflowFile?,
        isOnline: Boolean,
        isBusy: Boolean,
        isPaused: Boolean,
        readError: String?,
    ): Decision {
        if (readError != null || file == null) {
            return Decision(
                matchedPending = null,
                changedWhileOpening = false,
                unreadable = false,
                problems = emptyList(),
                choosesVersion = false,
                canApprove = false,
                canKeepMine = false,
                approveHash = null,
                keepMineHash = null,
            )
        }

        val readPending = file.pending
        val entryPending = file.entry.pending
        if (readPending == null || entryPending == null || readPending.hash.isEmpty() || readPending.hash != entryPending.hash) {
            return Decision(
                matchedPending = null,
                changedWhileOpening = false,
                unreadable = true,
                problems = readPending?.problems.orEmpty(),
                choosesVersion = false,
                canApprove = false,
                canKeepMine = false,
                approveHash = null,
                keepMineHash = null,
            )
        }

        val changedWhileOpening = expectedHash.isNotEmpty() && readPending.hash != expectedHash
        val chooses = readPending.choosesVersion
        val stagedWorkflow = readPending.workflow
        val incomplete = readPending.unreadablePayload ||
            (stagedWorkflow != null && !PendingWorkflowRead.isCompleteWorkflow(stagedWorkflow))
        val missingBaseline = file.entry.workflow == null && !chooses
        val missingActiveText = file.entry.workflow != null && file.text == null
        val unreadable = stagedWorkflow == null ||
            incomplete ||
            readPending.text.isEmpty() ||
            missingBaseline ||
            missingActiveText

        val interactive = isOnline && !isBusy && !isPaused
        val canApprove = interactive && !unreadable && readPending.isApprovable
        val canKeepMine = interactive && chooses && !unreadable

        return Decision(
            matchedPending = readPending,
            changedWhileOpening = changedWhileOpening,
            unreadable = unreadable,
            incomplete = incomplete,
            problems = readPending.problems,
            choosesVersion = chooses,
            canApprove = canApprove,
            canKeepMine = canKeepMine,
            approveHash = if (canApprove) readPending.hash else null,
            keepMineHash = if (canKeepMine) readPending.hash else null,
        )
    }

    /** Hash for approving the current (active) workflow version only; never reads `entry.pending`. */
    fun currentApprovalHash(entry: WorkflowEntry): String? {
        val waits = entry.approval == WorkflowApproval.PENDING || entry.approval == WorkflowApproval.CHANGED
        if (!waits || entry.workflow == null || entry.hash.isEmpty()) return null
        return entry.hash
    }

    /** Re-verifies right after authentication that the exact shown pending version is still staged and approvable. */
    fun verifyBeforeApprovePending(
        shownHash: String,
        latestEntry: WorkflowEntry?,
        file: WorkflowFile?,
        isOnline: Boolean,
    ): Boolean {
        if (!isOnline || shownHash.isEmpty()) return false
        val latestPending = latestEntry?.pending ?: return false
        val readPending = file?.pending ?: return false
        val fileEntryPending = file.entry.pending ?: return false
        if (latestPending.hash != shownHash || readPending.hash != shownHash || fileEntryPending.hash != shownHash) {
            return false
        }
        if (!readPending.isApprovable) return false
        if (file.entry.workflow == null && !readPending.choosesVersion) return false
        if (file.entry.workflow != null && file.text == null) return false
        return true
    }
}
