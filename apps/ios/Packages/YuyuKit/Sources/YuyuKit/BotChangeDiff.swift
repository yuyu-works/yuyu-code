import Foundation

/// Pure structured diff for a `BotChangeEntry` comparing `before` and `bot`, including skills/MCP
/// tool additions and removals, installed-tools switch changes, and detection of unshown fields.
public struct BotChangeDiff: Hashable, Sendable {
  public enum GrantChange: Hashable, Sendable, Identifiable {
    case added(BotGrant)
    case removed(BotGrant)
    case changed(from: BotGrant, to: BotGrant)

    public var id: String {
      switch self {
      case .added(let g): "+\(g.id)"
      case .removed(let g): "-\(g.id)"
      case .changed(_, let to): "~\(to.id)"
      }
    }
  }

  public var isUpdate: Bool
  public var nameChanged: Bool
  public var handleChanged: Bool
  public var descriptionChanged: Bool
  public var avatarChanged: Bool
  public var agentChanged: Bool
  public var modelChanged: Bool
  public var effortChanged: Bool
  public var limitsChanged: Bool
  public var grantChanges: [GrantChange]
  public var addedTools: [BotChangeEntry.ToolItem]
  public var removedTools: [BotChangeEntry.ToolItem]
  public var installedToolsChanged: Bool
  public var showWorkInProjectsChanged: Bool
  public var roleMarkdownChanged: Bool
  /// True when `before` and `bot` differ on fields this phone cannot list, or unknown fields exist.
  public var hasUnshownDifferences: Bool

  /// True when any rendered field differs (on update).
  public var hasRenderedUpdateChange: Bool {
    nameChanged || handleChanged || descriptionChanged || avatarChanged || agentChanged || modelChanged
      || effortChanged || limitsChanged || !grantChanges.isEmpty || !addedTools.isEmpty
      || !removedTools.isEmpty || installedToolsChanged || showWorkInProjectsChanged || roleMarkdownChanged
  }

  /// True when `ownTools` or `installedTools` change (matching the host `shown: ["tools"]` gate).
  public var hasToolChanges: Bool {
    !addedTools.isEmpty || !removedTools.isEmpty || installedToolsChanged
  }

  public static func compute(for entry: BotChangeEntry) -> BotChangeDiff {
    let after = entry.bot
    if entry.action == .delete {
      return BotChangeDiff(
        isUpdate: false, nameChanged: false, handleChanged: false, descriptionChanged: false,
        avatarChanged: false, agentChanged: false, modelChanged: false, effortChanged: false,
        limitsChanged: false, grantChanges: [], addedTools: [], removedTools: [],
        installedToolsChanged: false, showWorkInProjectsChanged: false, roleMarkdownChanged: false,
        hasUnshownDifferences: false)
    }

    if entry.action == .create || entry.before == nil {
      let hasRole = !(after.roleMarkdown?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
      // When `grants` is present (even if empty), the five legacy grant mirrors are redundant.
      // When `grants` is absent on a create card from an old host, legacy host/target grants cannot be shown.
      let legacyCreateUnshown =
        after.grants == nil && (!(after.authorizedHosts ?? []).isEmpty || !after.targets.isEmpty)
      let emptyRoleEdit = entry.action == .roleEdit && !hasRole
      let unshown =
        !after.unknownFields.isEmpty
        || after.hasUnreadableGrants
        || after.hasUnreadableOwnTools
        || legacyCreateUnshown
        || emptyRoleEdit
      return BotChangeDiff(
        isUpdate: false, nameChanged: false, handleChanged: false, descriptionChanged: false,
        avatarChanged: false, agentChanged: false, modelChanged: false, effortChanged: false,
        limitsChanged: false, grantChanges: [],
        addedTools: after.ownTools ?? [],
        removedTools: [],
        installedToolsChanged: after.installedTools == false,
        showWorkInProjectsChanged: after.showWorkInProjects != nil,
        roleMarkdownChanged: hasRole,
        hasUnshownDifferences: unshown)
    }

    let before = entry.before!
    let nameChanged = before.name != after.name
    let handleChanged = before.handle != after.handle
    let descriptionChanged = before.description != after.description
    let avatarChanged = before.avatar != after.avatar
    let agentChanged = before.agentId != after.agentId
    let modelChanged = (before.model ?? "") != (after.model ?? "")
    let effortChanged = (before.effort ?? "") != (after.effort ?? "")
    let limitsChanged = before.limits != after.limits
    let showWorkInProjectsChanged =
      (before.showWorkInProjects != nil || after.showWorkInProjects != nil)
      && (before.showWorkInProjects == true) != (after.showWorkInProjects == true)
    let roleMarkdownChanged = (before.roleMarkdown ?? "") != (after.roleMarkdown ?? "")

    let grantChanges = diffGrants(before: before.grants ?? [], after: after.grants ?? [])

    let beforeToolKeys = Set((before.ownTools ?? []).map(\.key))
    let afterToolKeys = Set((after.ownTools ?? []).map(\.key))
    let addedTools = (after.ownTools ?? []).filter { !beforeToolKeys.contains($0.key) }
    let removedTools = (before.ownTools ?? []).filter { !afterToolKeys.contains($0.key) }
    let installedToolsChanged = (before.installedTools != false) != (after.installedTools != false)

    let renderedChanged =
      nameChanged || handleChanged || descriptionChanged || avatarChanged || agentChanged || modelChanged
      || effortChanged || limitsChanged || !grantChanges.isEmpty || !addedTools.isEmpty
      || !removedTools.isEmpty || installedToolsChanged || showWorkInProjectsChanged || roleMarkdownChanged

    // Both sides carrying `grants` (even empty arrays) already express authorization via `grants`;
    // ignore the 5 host-derived legacy mirrors (`legacyCardFields`) so grant edits remain approvable.
    let bothHaveGrants = before.grants != nil && after.grants != nil
    let legacyFieldsDiffer =
      !bothHaveGrants
      && (before.scope != after.scope
        || before.targets != after.targets
        || before.authorizedHosts != after.authorizedHosts
        || before.unassignedTargetPolicy != after.unassignedTargetPolicy
        || before.targetMode != after.targetMode)

    let unreadableGrants = before.hasUnreadableGrants || after.hasUnreadableGrants
    let unreadableTools = before.hasUnreadableOwnTools || after.hasUnreadableOwnTools
    let hiddenFieldDiff =
      before.unknownFields != after.unknownFields
      || unreadableGrants
      || unreadableTools
      || legacyFieldsDiffer
      || !renderedChanged

    return BotChangeDiff(
      isUpdate: true,
      nameChanged: nameChanged,
      handleChanged: handleChanged,
      descriptionChanged: descriptionChanged,
      avatarChanged: avatarChanged,
      agentChanged: agentChanged,
      modelChanged: modelChanged,
      effortChanged: effortChanged,
      limitsChanged: limitsChanged,
      grantChanges: grantChanges,
      addedTools: addedTools,
      removedTools: removedTools,
      installedToolsChanged: installedToolsChanged,
      showWorkInProjectsChanged: showWorkInProjectsChanged,
      roleMarkdownChanged: roleMarkdownChanged,
      hasUnshownDifferences: hiddenFieldDiff)
  }

  static func widensGrants(before: [BotGrant], after: [BotGrant]) -> Bool {
    diffGrants(before: before, after: after).contains { change in
      switch change {
      case .added: true
      case .removed: false
      case .changed(let from, let to):
        switch (from, to) {
        case (.project(_, _, _, _, let a), .project(_, _, _, _, let b)),
          (.folder(_, _, _, _, let a), .folder(_, _, _, _, let b)),
          (.computer(_, _, let a), .computer(_, _, let b)):
          b.rank > a.rank
        case (.ssh(_, _, let a), .ssh(_, _, let b)): b.rank > a.rank
        default: true
        }
      }
    }
  }

  private static func diffGrants(before: [BotGrant], after: [BotGrant]) -> [GrantChange] {
    let beforeById = Dictionary(before.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    let afterById = Dictionary(after.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    var out: [GrantChange] = []
    for grant in after {
      if let prev = beforeById[grant.id] {
        if !sameGrantLevel(prev, grant) {
          out.append(.changed(from: prev, to: grant))
        }
      } else {
        out.append(.added(grant))
      }
    }
    for grant in before where afterById[grant.id] == nil {
      out.append(.removed(grant))
    }
    return out
  }

  private static func sameGrantLevel(_ lhs: BotGrant, _ rhs: BotGrant) -> Bool {
    switch (lhs, rhs) {
    case (.project(_, _, _, _, let a), .project(_, _, _, _, let b)): a == b
    case (.folder(_, _, _, _, let a), .folder(_, _, _, _, let b)): a == b
    case (.computer(_, _, let a), .computer(_, _, let b)): a == b
    case (.ssh(_, _, let a), .ssh(_, _, let b)): a == b
    case (.mcpTool, .mcpTool): true
    case (.unsupported(let a), .unsupported(let b)): a == b
    default: false
    }
  }
}

extension BotChangeEntry {
  /// Computed structured diff between `before` and `bot`.
  public var diff: BotChangeDiff { BotChangeDiff.compute(for: self) }

  /// True when this change includes differences this app cannot show, so confirmation must be blocked.
  public var hasUnshownChanges: Bool { diff.hasUnshownDifferences }

  /// Capabilities actually rendered on screen for `bots.answerChange`'s `shown` field.
  /// Never claims `"tools"` when `ownTools` failed to decode or any unshown change exists.
  public var shownCapabilities: [String] {
    guard !hasUnshownChanges, !bot.hasUnreadableOwnTools, !(before?.hasUnreadableOwnTools == true) else {
      return []
    }
    return ["tools"]
  }
}
