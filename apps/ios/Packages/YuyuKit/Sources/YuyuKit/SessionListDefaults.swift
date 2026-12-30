import Foundation

/// Whether a session-list group starts open on its own or collapsed as a disclosure card.
public enum SessionListGroupKind: Hashable, Sendable {
  /// Always shown open (main chat, waiting, running, pinned, today, yesterday, or unsorted all).
  case open
  /// Older date group that starts collapsed (earlier this week, month).
  case closedDate
  /// Project group in a "By project" list that starts collapsed.
  case closedProject
}

/// One group of a session list, in display order.
public struct SessionListGroupSlot<Key: Hashable & Sendable>: Hashable, Sendable {
  public let key: Key
  public let kind: SessionListGroupKind

  public init(key: Key, kind: SessionListGroupKind) {
    self.key = key
    self.kind = kind
  }
}

/// Pure default-expansion decision for a session list, shared by Project, Bot work, and Bot chats.
public enum SessionListDefaultExpansion {
  /// Picks the one collapsed group to open by default when a page first has content, or `nil`
  /// when nothing extra should open.
  public static func initialOpen<Key: Hashable & Sendable>(
    _ groups: [SessionListGroupSlot<Key>]
  ) -> Key? {
    guard let first = groups.first else { return nil }
    guard !groups.contains(where: { $0.kind == .open }) else { return nil }
    switch first.kind {
    case .open:
      return nil
    case .closedDate:
      return first.key
    case .closedProject:
      return groups.count == 1 ? first.key : nil
    }
  }
}

/// Tracks open collapsible groups for one list scope (a project, tab, or Bot) and decides the
/// default open group at most once per scope on the first non-empty, non-searching render.
public struct SessionListExpansionState<Scope: Hashable & Sendable, Key: Hashable & Sendable>: Equatable, Sendable {
  public private(set) var scope: Scope?
  public private(set) var expanded: Set<Key>
  public private(set) var decided: Bool

  public init(scope: Scope? = nil, expanded: Set<Key> = [], decided: Bool = false) {
    self.scope = scope
    self.expanded = expanded
    self.decided = decided
  }

  /// Open groups to render right now. Before the first non-empty, non-searching render is
  /// committed for `currentScope`, previews `initialOpen(groups)` so frame 1 never flashes closed.
  public func visibleExpanded(
    for groups: [SessionListGroupSlot<Key>],
    scope currentScope: Scope,
    searching: Bool
  ) -> Set<Key> {
    let activeExpanded = scope == currentScope ? expanded : []
    let activeDecided = scope == currentScope && decided
    guard !activeDecided, !searching, !groups.isEmpty else { return activeExpanded }
    if let initial = SessionListDefaultExpansion.initialOpen(groups) {
      return activeExpanded.union([initial])
    }
    return activeExpanded
  }

  /// Atomically switches scopes when needed and commits the one-time default decision once the
  /// scope first has content outside search. Returns `true` when state changed.
  @discardableResult
  public mutating func sync(
    scope currentScope: Scope,
    groups: [SessionListGroupSlot<Key>],
    searching: Bool
  ) -> Bool {
    var changed = false
    if scope != currentScope {
      scope = currentScope
      expanded = []
      decided = false
      changed = true
    }
    if !decided, !searching, !groups.isEmpty {
      decided = true
      if let initial = SessionListDefaultExpansion.initialOpen(groups) {
        expanded.insert(initial)
      }
      changed = true
    }
    return changed
  }

  /// Commits any pending initial state for `currentScope` and toggles `key`.
  public mutating func toggle(
    _ key: Key,
    scope currentScope: Scope,
    groups: [SessionListGroupSlot<Key>],
    searching: Bool = false
  ) {
    _ = sync(scope: currentScope, groups: groups, searching: searching)
    expanded.formSymmetricDifference([key])
  }

  /// Clears open groups and allows the next non-empty render to decide again.
  public mutating func reset() {
    scope = nil
    expanded = []
    decided = false
  }
}
