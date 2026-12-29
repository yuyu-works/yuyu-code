import Foundation

/// Localized labels and descriptions for fixed permission and plan option IDs emitted by Claude
/// Code, Codex, and Yuyu Code. Unknown or dynamic rule IDs return `nil` so callers fall back to
/// the host-supplied `option.name` and `option.description`.
public enum PermissionOptionCopy {
  private static let stepReadOnlyOptionId = "__kettu_allow_read_only__"

  /// Truthful generic label derived solely from `kind`.
  private static func kindTitle(_ kind: PermissionKind, isEdit: Bool) -> String {
    switch kind {
    case .allowOnce: isEdit ? t("Allow this edit") : t("Allow once")
    case .allowAlways: t("Always allow")
    case .rejectOnce: t("Deny")
    case .rejectAlways: t("Always deny")
    }
  }

  /// Returns the localized display title for a fixed option ID, gated by `kind` when provided so a
  /// spoofed or mismatched `optionId` (such as `allow_once` with `kind == .allowAlways`) never
  /// misrepresents the option's actual permission semantics.
  public static func title(
    optionId: String?,
    kind: PermissionKind? = nil,
    isEdit: Bool = false,
    note: Bool = false,
    hasMultipleRejects: Bool = false
  ) -> String? {
    guard let optionId else { return nil }
    switch optionId {
    case kettuAllowBotMcpOptionId:
      if let kind, !kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Always allow for this Bot")
    case kettuAllowSessionOptionId:
      if let kind, !kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Always allow in this session")
    case "allow_once", "allow-once":
      if let kind, kind != .allowOnce { return kindTitle(kind, isEdit: isEdit) }
      return isEdit ? t("Allow this edit") : t("Allow once")
    case "allow_for_session", "allow_session", "allow_permissions_session":
      if let kind, !kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Allow for this session")
    case "allow_always":
      if let kind, kind != .allowAlways { return kindTitle(kind, isEdit: isEdit) }
      return t("Always allow")
    case "allow_permissions_turn":
      if let kind, kind != .allowOnce { return kindTitle(kind, isEdit: isEdit) }
      return t("Allow for this turn")
    case "decline", "reject_permissions":
      if let kind, kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return hasMultipleRejects ? t("Deny, and keep going") : t("Deny")
    case "cancel":
      if let kind, kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Deny, and say what to do instead")
    case "dismiss":
      if let kind, kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Dismiss without answering")
    case "reject" where note, "keep_planning":
      if let kind, kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Keep planning")
    case "reject", "reject-once":
      if let kind, kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return kind == .rejectAlways ? t("Always deny") : t("Deny")
    case "exit-plan-auto":
      if let kind, !kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Auto")
    case "exit-plan-accept-edits":
      if let kind, !kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Accept edits")
    case "exit-plan-default":
      if let kind, !kind.allows { return kindTitle(kind, isEdit: isEdit) }
      return t("Ask before edits")
    default:
      return nil
    }
  }

  /// Truthful generic scope label for an unrecognized option, elevating session-scoped IDs when
  /// `kind == .allowOnce` and never understating `.allowAlways`.
  private static func fallbackScopeTitle(for option: PendingPermission.Option, isEdit: Bool) -> String {
    switch option.kind {
    case .allowOnce:
      if option.id.lowercased().contains("session") {
        return t("Allow for this session")
      }
      return isEdit ? t("Allow this edit") : t("Allow once")
    case .allowAlways:
      return t("Always allow")
    case .rejectOnce:
      return t("Deny")
    case .rejectAlways:
      return t("Always deny")
    }
  }

  /// Localized title for an option, checking fixed option IDs and structured host templates first.
  /// When neither recognizes the option, states the actual permission scope (`Allow once`,
  /// `Allow for this session`, `Always allow`, `Deny`, or `Always deny`) before appending the
  /// visibly-marked agent wording as context so an unknown option cannot disguise a wider scope.
  public static func title(
    for option: PendingPermission.Option,
    isEdit: Bool = false,
    hasMultipleRejects: Bool = false,
    fallback: String? = nil
  ) -> String {
    if let known = title(
      optionId: option.id,
      kind: option.kind,
      isEdit: isEdit,
      note: option.note == true,
      hasMultipleRejects: hasMultipleRejects
    ) {
      return known
    }
    if fallback == nil, let resolved = option.resolvedLocalizedName {
      if option.id == stepReadOnlyOptionId {
        guard option.kind == .allowAlways else { return kindTitle(option.kind, isEdit: isEdit) }
        if let scope = description(for: option), !scope.isEmpty {
          return "\(VisibleText.marked(resolved))\n\(VisibleText.marked(scope))"
        }
      }
      return VisibleText.marked(resolved)
    }
    let rawCandidate = fallback ?? option.name
    let marked = VisibleText.marked(rawCandidate).trimmingCharacters(in: .whitespacesAndNewlines)
    let normalized = marked.lowercased()
    let isKnownDynamicRuleId =
      option.id == "allow-with-updates" || option.id == "accept_execpolicy_amendment"
    if fallback == nil, isKnownDynamicRuleId, option.kind == .allowAlways,
      normalized.hasPrefix("always allow ")
    {
      return option.id == "allow-with-updates" ? YuyuBrand.brandRuleCodeSnippets(marked) : marked
    }
    let scopeTitle = fallbackScopeTitle(for: option, isEdit: isEdit)
    if marked.isEmpty || normalized == scopeTitle.lowercased() {
      return scopeTitle
    }
    switch option.kind {
    case .allowAlways:
      if ["allow once", "allow this edit", "always allow", "deny", "reject", "always deny", "always reject"]
        .contains(normalized)
      {
        return scopeTitle
      }
    case .allowOnce:
      if ["allow once", "allow this edit", "allow for this session", "deny", "reject", "always deny", "always reject"]
        .contains(normalized)
      {
        return scopeTitle
      }
    case .rejectOnce, .rejectAlways:
      if ["allow once", "allow this edit", "always allow", "allow", "deny", "reject", "always deny", "always reject"]
        .contains(normalized)
      {
        return scopeTitle
      }
    }
    if fallback != nil {
      return marked
    }
    return "\(scopeTitle) · \(marked)"
  }

  /// Returns the localized title for a settled permission answer when `optionId` is a known fixed
  /// ID consistent with `kind` that carries more specific copy than the generic `PermissionKind`
  /// label, or when a host `detailsName` would otherwise leak in the host's language.
  public static func settledTitle(
    optionId: String?,
    kind: PermissionKind? = nil,
    isEdit: Bool = false,
    hasDetailsName: Bool
  ) -> String? {
    guard let optionId else { return nil }
    switch optionId {
    case stepReadOnlyOptionId where kind == .allowAlways:
      return ty("Read-only for this step")
    case "allow_for_session", "allow_session", "allow_permissions_session",
      "allow_permissions_turn", "cancel", "dismiss",
      "exit-plan-auto", "exit-plan-accept-edits", "exit-plan-default":
      return title(optionId: optionId, kind: kind, isEdit: isEdit, hasMultipleRejects: true)
    case "allow_once", "allow-once", "allow_always", "decline", "reject_permissions", "reject", "reject-once":
      return hasDetailsName ? title(optionId: optionId, kind: kind, isEdit: isEdit, hasMultipleRejects: true) : nil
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
      if option.id == kettuAllowBotMcpOptionId, let description = option.description {
        return brandBotMcpDescription(description)
      }
      return option.description
    }
  }

  private static func brandBotMcpDescription(_ description: String) -> String {
    let enPrefix = "Always allow MCP tool kettu · "
    let enSuffix = " for this Bot across sessions"
    if description.hasPrefix(enPrefix), description.hasSuffix(enSuffix),
      description.count > enPrefix.count + enSuffix.count
    {
      let start = description.index(description.startIndex, offsetBy: enPrefix.count)
      let end = description.index(description.endIndex, offsetBy: -enSuffix.count)
      let tool = YuyuBrand.builtinToolName(String(description[start..<end]))
      return "Always allow MCP tool \(YuyuBrand.name) · \(tool)\(enSuffix)"
    }
    let zhPrefix = "在本 Bot 的所有会话中始终允许使用 MCP 工具 kettu · "
    if description.hasPrefix(zhPrefix), description.count > zhPrefix.count {
      let tool = YuyuBrand.builtinToolName(String(description.dropFirst(zhPrefix.count)))
      return "在本 Bot 的所有会话中始终允许使用 MCP 工具 \(YuyuBrand.chineseName) · \(tool)"
    }
    return description
  }
}
