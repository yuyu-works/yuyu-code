import Foundation

/// Localized labels and descriptions for fixed permission and plan option IDs emitted by Claude
/// Code, Codex, and Yuyu Code. Unknown or dynamic rule IDs return `nil` so callers fall back to
/// the host-supplied `option.name` and `option.description`.
public enum PermissionOptionCopy {
  /// Returns the localized display title for a fixed option ID, or `nil` for unknown/dynamic IDs.
  public static func title(
    optionId: String?,
    isEdit: Bool = false,
    note: Bool = false,
    hasMultipleRejects: Bool = false
  ) -> String? {
    guard let optionId else { return nil }
    switch optionId {
    case kettuAllowBotMcpOptionId:
      return t("Always allow for this Bot")
    case kettuAllowSessionOptionId:
      return t("Always allow in this session")
    case "allow_once", "allow-once":
      return isEdit ? t("Allow this edit") : t("Allow once")
    case "allow_for_session", "allow_session", "allow_permissions_session":
      return t("Allow for this session")
    case "allow_always":
      return t("Always allow")
    case "allow_permissions_turn":
      return t("Allow for this turn")
    case "decline", "reject_permissions":
      return hasMultipleRejects ? t("Deny, and keep going") : t("Deny")
    case "cancel":
      return t("Deny, and say what to do instead")
    case "dismiss":
      return t("Dismiss without answering")
    case "reject" where note, "keep_planning":
      return t("Keep planning")
    case "reject", "reject-once":
      return t("Deny")
    case "exit-plan-auto":
      return t("Auto")
    case "exit-plan-accept-edits":
      return t("Accept edits")
    case "exit-plan-default":
      return t("Ask before edits")
    default:
      return nil
    }
  }

  /// Localized title for an option, falling back to `fallback` (or `option.shownName`) for unknown IDs.
  public static func title(
    for option: PendingPermission.Option,
    isEdit: Bool = false,
    hasMultipleRejects: Bool = false,
    fallback: String? = nil
  ) -> String {
    title(
      optionId: option.id,
      isEdit: isEdit,
      note: option.note == true,
      hasMultipleRejects: hasMultipleRejects
    ) ?? fallback ?? option.shownName
  }

  /// Returns the localized title for a settled permission answer when `optionId` is a known fixed
  /// ID that carries more specific copy than the generic `PermissionKind` label, or when a host
  /// `detailsName` would otherwise leak in the host's language. Returns `nil` to let callers use
  /// their generic past-tense label or host `detailsName`.
  public static func settledTitle(
    optionId: String?,
    isEdit: Bool = false,
    hasDetailsName: Bool
  ) -> String? {
    guard let optionId else { return nil }
    switch optionId {
    case "allow_for_session", "allow_session", "allow_permissions_session",
      "allow_permissions_turn", "cancel", "dismiss",
      "exit-plan-auto", "exit-plan-accept-edits", "exit-plan-default":
      return title(optionId: optionId, isEdit: isEdit, hasMultipleRejects: true)
    case "allow_once", "allow-once", "allow_always", "decline", "reject_permissions", "reject", "reject-once":
      return hasDetailsName ? title(optionId: optionId, isEdit: isEdit, hasMultipleRejects: true) : nil
    default:
      return nil
    }
  }

  /// True when the session belongs to Claude Code (matching either the agent id or display name).
  public static func isClaudeAgent(agentId: String? = nil, agentName: String? = nil) -> Bool {
    if let agentId, agentId.lowercased().hasPrefix("claude") { return true }
    if let agentName, agentName.lowercased().contains("claude") { return true }
    return false
  }

  /// Returns the localized description for a fixed Claude Code plan option ID, or `nil` for
  /// non-Claude agents and unknown IDs so callers preserve the agent's own policy description.
  public static func description(optionId: String?, isClaude: Bool = false) -> String? {
    guard let optionId, isClaude else { return nil }
    switch optionId {
    case "exit-plan-auto":
      return t("Claude handles permission decisions")
    case "exit-plan-accept-edits":
      return t("Edits files freely; still asks before commands")
    case "exit-plan-default":
      return t("Asks before it changes a file or runs a command")
    default:
      return nil
    }
  }

  /// Localized description for an option, falling back to `option.description` for non-Claude
  /// agents and unknown IDs. Also matches Claude's exact English descriptions when a custom
  /// Claude account name does not carry "Claude" in its display name.
  public static func description(
    for option: PendingPermission.Option,
    isClaude: Bool = false
  ) -> String? {
    if let localized = description(optionId: option.id, isClaude: isClaude) ?? option.descriptionTemplate?.text {
      return localized
    }
    switch (option.id, option.description) {
    case ("exit-plan-auto", "Claude handles permission decisions"):
      return t("Claude handles permission decisions")
    case ("exit-plan-accept-edits", "Edits files freely; still asks before commands"):
      return t("Edits files freely; still asks before commands")
    case ("exit-plan-default", "Asks before it changes a file or runs a command"):
      return t("Asks before it changes a file or runs a command")
    default:
      return option.description
    }
  }
}
