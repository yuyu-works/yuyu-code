import Foundation

/// Structured security and change summary between an active workflow and a staged newer version.
public struct WorkflowVersionDiff: Hashable, Sendable {
  public enum StepChangeKind: String, Hashable, Sendable {
    case name
    case prompt
    case mode
    case output
    case by
    case handIn = "hand_in"
    case youReview = "you_review"
    case interactive
    case outcomes
    case tools
    case role
    case host
    case project
    case permission
    case allowedPaths = "allowed_paths"
    case reviewOf = "review_of"
    case hint
  }

  public struct AddedStep: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var by: StepBy
    public var youReview: Bool
    public var mcp: [String]
    public var skills: [String]
    public var host: String?
    public var hasPrompt: Bool
  }

  public struct RemovedStep: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var hadReviewGate: Bool
  }

  public struct ModifiedStep: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var changes: [StepChangeKind]
    public var addedMcp: [String]
    public var removedMcp: [String]
    public var addedSkills: [String]
    public var removedSkills: [String]
    public var reviewGateRemoved: Bool
    public var reviewGateAdded: Bool
    public var hostChanged: Bool
  }

  public var hasBaseline: Bool
  public var metaChanged: [String]
  public var stepsAdded: [AddedStep]
  public var stepsRemoved: [RemovedStep]
  public var stepsModified: [ModifiedStep]
  public var toolsAddedMcp: [String]
  public var toolsAddedSkills: [String]
  public var promptChanged: Bool
  public var reviewGateRemoved: Bool
  public var remoteHostChanged: Bool
  /// Step IDs in the candidate version that pause for the user (`by == .you` or `youReview`).
  public var confirmationStepIds: [String]
  public var pinsKept: [String]
  public var pinsDropped: [String]

  public var hasStepsDelta: Bool {
    !stepsAdded.isEmpty || !stepsRemoved.isEmpty || !stepsModified.isEmpty
  }

  public var hasAddedTools: Bool {
    !toolsAddedMcp.isEmpty || !toolsAddedSkills.isEmpty
  }

  public static func compute(
    current prev: Workflow?,
    next: Workflow,
    pins: [String: StepPick] = [:]
  ) -> WorkflowVersionDiff {
    let validAgentSteps = Set(next.steps.filter { $0.by == .agent }.map(\.id))
    let sortedPinKeys = pins.keys.sorted()
    var pinsKept: [String] = []
    var pinsDropped: [String] = []
    for stepId in sortedPinKeys {
      if validAgentSteps.contains(stepId) {
        pinsKept.append(stepId)
      } else {
        pinsDropped.append(stepId)
      }
    }

    let confirmationStepIds = next.steps.filter { $0.by == .you || $0.youReview }.map(\.id)
    let nextTools = collectTools(next)

    guard let prev else {
      return WorkflowVersionDiff(
        hasBaseline: false,
        metaChanged: [],
        stepsAdded: [],
        stepsRemoved: [],
        stepsModified: [],
        toolsAddedMcp: nextTools.mcp,
        toolsAddedSkills: nextTools.skills,
        promptChanged: false,
        reviewGateRemoved: false,
        remoteHostChanged: false,
        confirmationStepIds: confirmationStepIds,
        pinsKept: pinsKept,
        pinsDropped: pinsDropped
      )
    }

    var metaChanged: [String] = []
    if prev.name != next.name { metaChanged.append("name") }
    if prev.description.trimmingCharacters(in: .whitespacesAndNewlines)
      != next.description.trimmingCharacters(in: .whitespacesAndNewlines)
    {
      metaChanged.append("description")
    }
    if prev.sendBackLimit != next.sendBackLimit { metaChanged.append("send_back_limit") }
    if (prev.parallel ?? 3) != (next.parallel ?? 3) { metaChanged.append("parallel") }
    if prev.maxRounds != next.maxRounds { metaChanged.append("max_rounds") }
    if prev.maxDurationMinutes != next.maxDurationMinutes { metaChanged.append("max_duration_minutes") }

    let prevById = Dictionary(prev.steps.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let nextById = Dictionary(next.steps.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

    var stepsAdded: [AddedStep] = []
    var stepsModified: [ModifiedStep] = []
    for step in next.steps {
      if let oldStep = prevById[step.id] {
        if let mod = diffStep(prev: oldStep, next: step) {
          stepsModified.append(mod)
        }
      } else {
        stepsAdded.append(
          AddedStep(
            id: step.id,
            name: step.name,
            by: step.by,
            youReview: step.youReview,
            mcp: step.tools.mcp,
            skills: step.tools.skills,
            host: normalizedHost(step.host),
            hasPrompt: !step.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          ))
      }
    }

    var stepsRemoved: [RemovedStep] = []
    var seenRemovedIds = Set<String>()
    for oldStep in prev.steps where nextById[oldStep.id] == nil {
      if seenRemovedIds.insert(oldStep.id).inserted {
        stepsRemoved.append(
          RemovedStep(
            id: oldStep.id,
            name: oldStep.name,
            hadReviewGate: oldStep.by == .you || oldStep.youReview
          ))
      }
    }

    let prevTools = collectTools(prev)
    let toolsAddedMcp = setDiff(nextTools.mcp, prevTools.mcp)
    let toolsAddedSkills = setDiff(nextTools.skills, prevTools.skills)

    // Strictly flag prompt changes for both edited prompts and newly added steps with prompts.
    let promptChanged =
      stepsModified.contains { $0.changes.contains(.prompt) }
      || stepsAdded.contains { $0.hasPrompt }
    let reviewGateRemoved =
      stepsModified.contains { $0.reviewGateRemoved }
      || stepsRemoved.contains { $0.hadReviewGate }
    let remoteHostChanged =
      stepsAdded.contains { $0.host != nil }
      || stepsModified.contains { $0.hostChanged }

    return WorkflowVersionDiff(
      hasBaseline: true,
      metaChanged: metaChanged,
      stepsAdded: stepsAdded,
      stepsRemoved: stepsRemoved,
      stepsModified: stepsModified,
      toolsAddedMcp: toolsAddedMcp,
      toolsAddedSkills: toolsAddedSkills,
      promptChanged: promptChanged,
      reviewGateRemoved: reviewGateRemoved,
      remoteHostChanged: remoteHostChanged,
      confirmationStepIds: confirmationStepIds,
      pinsKept: pinsKept,
      pinsDropped: pinsDropped
    )
  }

  private static func normalizedHost(_ host: String?) -> String? {
    guard let raw = host?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
    let lower = raw.lowercased()
    if lower.isEmpty || lower == "local" || lower == "self" || lower == "this" { return nil }
    return raw
  }

  private static func setDiff(_ next: [String], _ prev: [String]) -> [String] {
    let prevSet = Set(prev)
    return Array(Set(next.filter { !prevSet.contains($0) })).sorted()
  }

  private static func sameSet(_ a: [String], _ b: [String]) -> Bool {
    Set(a) == Set(b)
  }

  private static func collectTools(_ workflow: Workflow) -> (mcp: [String], skills: [String]) {
    var mcp = Set<String>()
    var skills = Set<String>()
    for step in workflow.steps {
      mcp.formUnion(step.tools.mcp)
      skills.formUnion(step.tools.skills)
    }
    return (mcp.sorted(), skills.sorted())
  }

  private static func diffStep(prev: WorkflowStep, next: WorkflowStep) -> ModifiedStep? {
    var changes: [StepChangeKind] = []
    if prev.name != next.name { changes.append(.name) }
    if prev.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
      != next.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    {
      changes.append(.prompt)
    }
    if (prev.mode ?? "") != (next.mode ?? "") { changes.append(.mode) }
    if (prev.output ?? "") != (next.output ?? "") { changes.append(.output) }
    if prev.by != next.by { changes.append(.by) }
    if prev.handIn != next.handIn { changes.append(.handIn) }
    if prev.youReview != next.youReview { changes.append(.youReview) }
    if (prev.interactive ?? false) != (next.interactive ?? false) { changes.append(.interactive) }
    if prev.outcomes != next.outcomes { changes.append(.outcomes) }

    let addedMcp = setDiff(next.tools.mcp, prev.tools.mcp)
    let removedMcp = setDiff(prev.tools.mcp, next.tools.mcp)
    let addedSkills = setDiff(next.tools.skills, prev.tools.skills)
    let removedSkills = setDiff(prev.tools.skills, next.tools.skills)
    if !addedMcp.isEmpty || !removedMcp.isEmpty || !addedSkills.isEmpty || !removedSkills.isEmpty {
      changes.append(.tools)
    }

    if (prev.role ?? "") != (next.role ?? "") { changes.append(.role) }
    let hostChanged = normalizedHost(prev.host) != normalizedHost(next.host)
    if hostChanged { changes.append(.host) }
    if (prev.project ?? "") != (next.project ?? "") { changes.append(.project) }
    if (prev.permission ?? "") != (next.permission ?? "") { changes.append(.permission) }
    if !sameSet(prev.allowedPaths ?? [], next.allowedPaths ?? []) { changes.append(.allowedPaths) }
    if !sameSet(prev.reviewOf, next.reviewOf) { changes.append(.reviewOf) }
    if (prev.hint ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      != (next.hint ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    {
      changes.append(.hint)
    }

    guard !changes.isEmpty else { return nil }
    let prevGate = prev.by == .you || prev.youReview
    let nextGate = next.by == .you || next.youReview
    return ModifiedStep(
      id: next.id,
      name: next.name,
      changes: changes,
      addedMcp: addedMcp,
      removedMcp: removedMcp,
      addedSkills: addedSkills,
      removedSkills: removedSkills,
      reviewGateRemoved: prevGate && !nextGate,
      reviewGateAdded: !prevGate && nextGate,
      hostChanged: hostChanged
    )
  }
}

/// Strict gating and copy selection for reviewing a staged workflow version without mixing hashes.
public enum WorkflowVersionReviewPolicy {
  public enum BannerKind: Hashable, Sendable {
    case edited
    case mayEdited
    case named(String)
    case unnamed
  }

  public enum EditNoteKind: Hashable, Sendable {
    case copyKeptUndoable
    case replacesEdits
    case mayReplaceEdits
    case none
  }

  public struct Decision: Hashable, Sendable {
    public var matchedPending: PendingWorkflowRead?
    public var changedWhileOpening: Bool
    public var unreadable: Bool
    public var incomplete: Bool
    public var problems: [WorkflowProblem]
    public var choosesVersion: Bool
    public var canApprove: Bool
    public var canKeepMine: Bool
    public var approveHash: String?
    public var keepMineHash: String?
  }

  public static func bannerKind(for pending: WorkflowEntry.PendingVersion) -> BannerKind {
    if pending.choosesVersion {
      return pending.edited == true ? .edited : .mayEdited
    }
    let version = pending.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return version.isEmpty ? .unnamed : .named(version)
  }

  public static func bannerKind(for pending: PendingWorkflowRead) -> BannerKind {
    if pending.choosesVersion {
      return pending.edited == true ? .edited : .mayEdited
    }
    let version = pending.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return version.isEmpty ? .unnamed : .named(version)
  }

  public static func editNoteKind(for pending: PendingWorkflowRead) -> EditNoteKind {
    if pending.choosesVersion { return .copyKeptUndoable }
    if pending.edited == true { return .replacesEdits }
    if pending.edited == nil { return .mayReplaceEdits }
    return .none
  }

  /// Evaluates what actions are permitted in the version comparison sheet for a single read.
  public static func evaluate(
    expectedHash: String,
    file: WorkflowFile?,
    isOnline: Bool,
    isBusy: Bool,
    isPaused: Bool,
    readError: String?
  ) -> Decision {
    guard readError == nil, let file else {
      return Decision(
        matchedPending: nil,
        changedWhileOpening: false,
        unreadable: false,
        incomplete: false,
        problems: [],
        choosesVersion: false,
        canApprove: false,
        canKeepMine: false,
        approveHash: nil,
        keepMineHash: nil
      )
    }

    guard let readPending = file.pending,
      let entryPending = file.entry.pending,
      !readPending.hash.isEmpty,
      readPending.hash == entryPending.hash
    else {
      return Decision(
        matchedPending: nil,
        changedWhileOpening: false,
        unreadable: true,
        incomplete: false,
        problems: file.pending?.problems ?? [],
        choosesVersion: false,
        canApprove: false,
        canKeepMine: false,
        approveHash: nil,
        keepMineHash: nil
      )
    }

    let changedWhileOpening = !expectedHash.isEmpty && readPending.hash != expectedHash
    let chooses = readPending.choosesVersion
    let incomplete =
      readPending.unreadablePayload
      || (readPending.workflow.map { !PendingWorkflowRead.isCompleteWorkflow($0) } ?? false)
    let missingBaseline = file.entry.workflow == nil && !chooses
    let missingActiveText = file.entry.workflow != nil && file.text == nil
    let unreadable =
      readPending.workflow == nil
      || incomplete
      || readPending.text.isEmpty
      || missingBaseline
      || missingActiveText

    let interactive = isOnline && !isBusy && !isPaused
    let canApprove = interactive && !unreadable && readPending.isApprovable
    let canKeepMine = interactive && chooses && !unreadable

    return Decision(
      matchedPending: readPending,
      changedWhileOpening: changedWhileOpening,
      unreadable: unreadable,
      incomplete: incomplete,
      problems: readPending.problems,
      choosesVersion: chooses,
      canApprove: canApprove,
      canKeepMine: canKeepMine,
      approveHash: canApprove ? readPending.hash : nil,
      keepMineHash: canKeepMine ? readPending.hash : nil
    )
  }

  /// Hash for approving the current (active) workflow version only; never reads `entry.pending`.
  public static func currentApprovalHash(for entry: WorkflowEntry) -> String? {
    let waits = entry.approval == .pending || entry.approval == .changed
    guard waits, entry.workflow != nil, !entry.hash.isEmpty else { return nil }
    return entry.hash
  }

  /// Re-verifies right after authentication that the exact shown pending version is still staged and approvable.
  public static func verifyBeforeApprovePending(
    shownHash: String,
    latestEntry: WorkflowEntry?,
    file: WorkflowFile?,
    isOnline: Bool
  ) -> Bool {
    guard isOnline, !shownHash.isEmpty,
      let latest = latestEntry,
      let file,
      let latestPending = latest.pending,
      let readPending = file.pending,
      let fileEntryPending = file.entry.pending
    else { return false }

    guard latestPending.hash == shownHash,
      readPending.hash == shownHash,
      fileEntryPending.hash == shownHash,
      readPending.isApprovable
    else { return false }

    if file.entry.workflow == nil && !readPending.choosesVersion { return false }
    if file.entry.workflow != nil && file.text == nil { return false }
    return true
  }
}
