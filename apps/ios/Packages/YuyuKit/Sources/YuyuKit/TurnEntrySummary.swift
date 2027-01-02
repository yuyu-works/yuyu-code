import Foundation

/// Per-turn summary of the thread properties `SessionModel.entriesChanged` merges across turns,
/// computed once per dirty turn instead of rescanning the full thread on every streaming chunk.
public struct TurnEntrySummary: Equatable, Sendable {
  /// The first blocking waiting decision in this turn, in thread order.
  public var firstWaitingDecision: DecisionEntry?
  /// The last plan entry in this turn.
  public var latestPlan: PlanEntry?
  /// True when a non-steered user entry appears after `latestPlan` within this turn.
  public var hasNonSteeredUserAfterPlan: Bool
  /// True when any agent switch (`takeover`) appears in this turn.
  public var hasTakeover: Bool
  /// Own user prompt IDs appearing after the last `takeover` in this turn (or all of them when
  /// the turn has no `takeover`), eligible for Edit from here.
  public var editableOwnPromptIdsAfterLastTakeover: [String]
  /// ID of the last non-steered user entry in this turn.
  public var lastNonSteeredUserId: String?
  /// ID of the last `turn_end` entry in this turn.
  public var lastTurnEndId: String?
  /// True when this turn's first entry is a steered user message.
  public var startsWithSteeredUser: Bool
  /// True when any entry in this turn holds an active (granted and unrevoked) SSH lease.
  public var hasActiveSshLease: Bool

  public init(_ entries: ArraySlice<ThreadEntry>) {
    var firstWaitingDecision: DecisionEntry?
    var latestPlan: PlanEntry?
    var hasNonSteeredUserAfterPlan = false
    var hasTakeover = false
    var editableOwnPromptIds: [String] = []
    var lastNonSteeredUserId: String?
    var lastTurnEndId: String?
    var hasActiveSshLease = false

    let startsWithSteeredUser: Bool =
      if case .user(let user)? = entries.first { user.steered == true } else { false }

    for entry in entries {
      switch entry {
      case .decision(let decision):
        if firstWaitingDecision == nil, decision.isBlockingWaiting {
          firstWaitingDecision = decision
        }
      case .plan(let plan):
        latestPlan = plan
        hasNonSteeredUserAfterPlan = false
      case .user(let user):
        if user.steered != true {
          lastNonSteeredUserId = user.id
          if latestPlan != nil {
            hasNonSteeredUserAfterPlan = true
          }
        }
        if Rewind.isOwnPrompt(entry) {
          editableOwnPromptIds.append(user.id)
        }
      case .takeover:
        hasTakeover = true
        if !editableOwnPromptIds.isEmpty {
          editableOwnPromptIds.removeAll(keepingCapacity: false)
        }
      case .turnEnd(let end):
        lastTurnEndId = end.id
      case .sshAccess(let ask):
        if !hasActiveSshLease, ask.activeLeaseId != nil {
          hasActiveSshLease = true
        }
      default:
        break
      }
    }

    self.firstWaitingDecision = firstWaitingDecision
    self.latestPlan = latestPlan
    self.hasNonSteeredUserAfterPlan = hasNonSteeredUserAfterPlan
    self.hasTakeover = hasTakeover
    self.editableOwnPromptIdsAfterLastTakeover = editableOwnPromptIds
    self.lastNonSteeredUserId = lastNonSteeredUserId
    self.lastTurnEndId = lastTurnEndId
    self.startsWithSteeredUser = startsWithSteeredUser
    self.hasActiveSshLease = hasActiveSshLease
  }

  public init(_ entries: [ThreadEntry]) {
    self.init(entries[...])
  }
}

/// Merged thread-level facts produced from per-turn `TurnEntrySummary` values, matching the exact
/// definitions of the full-thread scans in `SessionModel.entriesChanged`.
public struct ThreadEntrySummary: Equatable, Sendable {
  public var waitingDecision: DecisionEntry?
  public var latestPlan: TurnPlan?
  public var editableOwnPromptIds: Set<String>
  public var lastTurnUserId: String?
  public var lastTurnEndId: String?
  public var overtakenEndIds: Set<String>
  public var hasActiveSshLease: Bool

  public init(
    waitingDecision: DecisionEntry? = nil,
    latestPlan: TurnPlan? = nil,
    editableOwnPromptIds: Set<String> = [],
    lastTurnUserId: String? = nil,
    lastTurnEndId: String? = nil,
    overtakenEndIds: Set<String> = [],
    hasActiveSshLease: Bool = false
  ) {
    self.waitingDecision = waitingDecision
    self.latestPlan = latestPlan
    self.editableOwnPromptIds = editableOwnPromptIds
    self.lastTurnUserId = lastTurnUserId
    self.lastTurnEndId = lastTurnEndId
    self.overtakenEndIds = overtakenEndIds
    self.hasActiveSshLease = hasActiveSshLease
  }

  /// Merges per-turn summaries in turn order.
  public static func merge<C: Collection>(
    _ turns: C,
    summary: (C.Element) -> TurnEntrySummary
  ) -> ThreadEntrySummary {
    guard !turns.isEmpty else { return ThreadEntrySummary() }

    var waitingDecision: DecisionEntry?
    var plan: PlanEntry?
    var planIsLatestTurns = true
    var lastTurnUserId: String?
    var lastTurnEndId: String?
    var overtakenEndIds: Set<String> = []
    var hasActiveSshLease = false
    var previousLastTurnEndId: String?
    var hasPrevious = false
    var lastTakeoverIndex: C.Index?

    var index = turns.startIndex
    while index != turns.endIndex {
      let turn = summary(turns[index])
      if waitingDecision == nil, let decision = turn.firstWaitingDecision {
        waitingDecision = decision
      }
      if let turnPlan = turn.latestPlan {
        plan = turnPlan
        planIsLatestTurns = !turn.hasNonSteeredUserAfterPlan
      } else if plan != nil, turn.lastNonSteeredUserId != nil {
        planIsLatestTurns = false
      }
      if let userId = turn.lastNonSteeredUserId {
        lastTurnUserId = userId
      }
      if hasPrevious, turn.startsWithSteeredUser, let prevEnd = previousLastTurnEndId {
        overtakenEndIds.insert(prevEnd)
      }
      previousLastTurnEndId = turn.lastTurnEndId
      hasPrevious = true
      if let endId = turn.lastTurnEndId {
        lastTurnEndId = endId
      }
      if !hasActiveSshLease, turn.hasActiveSshLease {
        hasActiveSshLease = true
      }
      if turn.hasTakeover {
        lastTakeoverIndex = index
      }
      turns.formIndex(after: &index)
    }

    var editableOwnPromptIds: Set<String> = []
    var editIndex = lastTakeoverIndex ?? turns.startIndex
    while editIndex != turns.endIndex {
      for id in summary(turns[editIndex]).editableOwnPromptIdsAfterLastTakeover {
        editableOwnPromptIds.insert(id)
      }
      turns.formIndex(after: &editIndex)
    }

    return ThreadEntrySummary(
      waitingDecision: waitingDecision,
      latestPlan: plan.map { TurnPlan(plan: $0, isLatestTurns: planIsLatestTurns) },
      editableOwnPromptIds: editableOwnPromptIds,
      lastTurnUserId: lastTurnUserId,
      lastTurnEndId: lastTurnEndId,
      overtakenEndIds: overtakenEndIds,
      hasActiveSshLease: hasActiveSshLease
    )
  }

  /// Convenience overload when the collection elements are `TurnEntrySummary` directly.
  public static func merge<C: Collection>(_ turns: C) -> ThreadEntrySummary where C.Element == TurnEntrySummary {
    merge(turns) { $0 }
  }
}
