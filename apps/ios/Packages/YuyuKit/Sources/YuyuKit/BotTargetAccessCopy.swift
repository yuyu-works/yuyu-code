import Foundation

/// Display wording for `BotTargetAccessEntry` across the inline Bot card and request cards/docks:
/// distinguishes all four grant levels, preserves full unshortened paths, marks hidden Unicode
/// characters, and labels computer-wide requests explicitly as the entire computer.
public enum BotTargetAccessCopy {
  /// True when the request targets the entire computer rather than a single project or folder.
  public static func isEntireComputer(_ entry: BotTargetAccessEntry) -> Bool {
    if entry.unregisterProjectOnly { return false }
    guard let path = entry.requestedProjectPath?.trimmingCharacters(in: .whitespacesAndNewlines) else {
      return true
    }
    return path.isEmpty
  }

  /// Whether this access request may be approved directly from a Bot summary page (Projects &
  /// computers or the Tasks board). Only requests scoped to a specific project/folder — neither
  /// the entire computer nor a register-as-project ask — allow inline approval there.
  public static func allowsInlineApproval(_ entry: BotTargetAccessEntry) -> Bool {
    !entry.unregisterProjectOnly && !isEntireComputer(entry) && !entry.registerProjectOnly && entry.handoff == nil
  }

  public static var removalTitle: String { ty("Remove projects from the sidebar?") }

  public static func removalTitle(count: Int?) -> String {
    guard let count, count > 1 else { return removalTitle }
    return ty("Remove \(count) projects from the sidebar?")
  }

  public static var removalNotice: String {
    ty("Files on disk and session history will be kept. Review on the computer.")
  }

  private static func removalDetails(_ entry: BotTargetAccessEntry) -> String {
    var projects = entry.availableProjects
    if let path = entry.requestedProjectPath, !projects.contains(where: { $0.path == path }) {
      projects.insert(.init(path: path, name: entry.requestedProjectName ?? ""), at: 0)
    }
    let targets = projects.map { project in
      [project.name, project.path].filter { !$0.isEmpty }.map { VisibleText.singleLine($0) }.joined(separator: " · ")
    }
    return ([VisibleText.singleLine(entry.hostName)] + targets + [removalNotice]).joined(separator: "\n")
  }

  /// Single-line visible display name for a Bot in approval titles and buttons.
  public static func botNameLabel(_ name: String) -> String {
    VisibleText.singleLine(name)
  }

  /// Single-line visible display name for a Bot SSH server target in approval titles and buttons.
  public static func sshServerLabel(name: String? = nil, alias: String, endpoint: String) -> String {
    guard let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return VisibleText.singleLine(alias.isEmpty ? endpoint : alias)
    }
    let address = VisibleText.singleLine(endpoint.isEmpty ? alias : endpoint)
    let title = VisibleText.singleLine(name)
    return address.isEmpty ? title : String(format: ty("ssh.serverLabel"), title, address)
  }

  /// Display name of the target Bot in a handoff request.
  public static func handoffBotLabel(_ handoff: BotTargetAccessEntry.Handoff) -> String {
    let trimmed = handoff.name.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty { return VisibleText.singleLine(trimmed) }
    return VisibleText.singleLine("@\(handoff.handle)")
  }

  /// Target label used in titles and action buttons, explicitly naming entire-computer scope.
  public static func targetLabel(for entry: BotTargetAccessEntry) -> String {
    if isEntireComputer(entry) {
      let host = VisibleText.marked(entry.hostName)
      return host.isEmpty ? t("the entire computer") : t("the entire computer \(host)")
    }
    if let name = entry.requestedProjectName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
      return VisibleText.marked(name)
    }
    if let path = entry.requestedProjectPath, !path.isEmpty {
      let base = (path as NSString).lastPathComponent
      return VisibleText.marked(base.isEmpty ? path : base)
    }
    return VisibleText.marked(entry.hostName)
  }

  /// Full unshortened location line: `<host> · Entire computer` for computer-wide requests, or
  /// `<host> · <full path>` with no parent-directory abbreviation.
  public static func placeLine(for entry: BotTargetAccessEntry) -> String {
    if entry.unregisterProjectOnly { return removalDetails(entry) }
    if let handoff = entry.handoff {
      let name = handoffBotLabel(handoff)
      return handoff.handle.isEmpty ? name : "\(name) (@\(VisibleText.marked(handoff.handle)))"
    }
    let host = VisibleText.marked(entry.hostName)
    if isEntireComputer(entry) {
      let scope = t("Entire computer")
      return host.isEmpty ? scope : "\(host) · \(scope)"
    }
    let fullPath = VisibleText.marked(entry.requestedProjectPath ?? "")
    return host.isEmpty ? fullPath : "\(host) · \(fullPath)"
  }

  /// Inline card title (`BotTargetAccessCard`) distinguishing all four grant levels.
  public static func cardTitle(for entry: BotTargetAccessEntry, level: BotGrantLevel) -> String {
    if entry.unregisterProjectOnly { return removalTitle(count: entry.availableProjects.count) }
    if let handoff = entry.handoff {
      return ty("Hand this job to \(handoffBotLabel(handoff))?")
    }
    let target = targetLabel(for: entry)
    if entry.registerProjectOnly {
      return t("Add \(target) as a project?")
    }
    let bot = botNameLabel(entry.botName)
    switch level {
    case .read:
      return t("Let \(bot) read \(target)?")
    case .write:
      return t("Let \(bot) change \(target)?")
    case .commands:
      return t("Let \(bot) change \(target) and run commands?")
    case .full:
      return t("Let \(bot) do anything in \(target) (Full access)?")
    }
  }

  /// Request card title (`RequestAsk`) distinguishing all four grant levels.
  public static func askTitle(for entry: BotTargetAccessEntry, level: BotGrantLevel) -> String {
    if entry.unregisterProjectOnly { return removalTitle(count: entry.availableProjects.count) }
    if let handoff = entry.handoff {
      return ty("Hand off to \(handoffBotLabel(handoff))")
    }
    let target = targetLabel(for: entry)
    switch level {
    case .read:
      return t("Read files in \(target)")
    case .write:
      return t("Change files in \(target)")
    case .commands:
      return t("Change files and run commands in \(target)")
    case .full:
      return t("Do anything in \(target) (Full access)")
    }
  }

  /// Permanent-allow button title distinguishing all four grant levels.
  public static func permanentAllowTitle(for entry: BotTargetAccessEntry, level: BotGrantLevel) -> String {
    let bot = botNameLabel(entry.botName)
    let target = targetLabel(for: entry)
    switch level {
    case .read:
      return t("Always let \(bot) read \(target)")
    case .write:
      return t("Always let \(bot) change \(target)")
    case .commands:
      return t("Always let \(bot) change \(target) and run commands")
    case .full:
      return t("Always let \(bot) do anything in \(target) (Full access)")
    }
  }

  /// Resolved receipt metadata for a settled `bot_target_access` allow outcome.
  public struct Receipt: Equatable, Sendable {
    public let registered: Bool
    public let migrated: Bool
    public let level: BotGrantLevel?

    public init(registered: Bool, migrated: Bool, level: BotGrantLevel?) {
      self.registered = registered
      self.migrated = migrated
      self.level = level
    }
  }

  /// Mirrors desktop `botTargetAccessReceipt` so legacy unchecked receipts never show a certain level.
  public static func receipt(
    for entry: BotTargetAccessEntry,
    permanent: Bool,
    level: BotGrantLevel?,
    promotedProject: Bool = false
  ) -> Receipt {
    let selected = level ?? entry.level
    let registered = permanent && (promotedProject || entry.registerProjectOnly)
    let folder = entry.existingFolderGrantLevel
    let computer = entry.existingComputerGrantLevel
    let migrated = permanent && !registered && entry.requestedFolder != true && (folder != nil || computer != nil)
    if !registered && !migrated {
      return Receipt(registered: registered, migrated: migrated, level: selected ?? .read)
    }
    if entry.grantsChecked, let level {
      return Receipt(registered: registered, migrated: migrated, level: level)
    }
    var known = level ?? .read
    if let folder, folder.rank > known.rank { known = folder }
    if let computer, computer.rank > known.rank { known = computer }
    let fallbackRank = (entry.level ?? .full).rank
    let uncertain =
      (computer == nil && (folder == nil || !entry.grantsChecked) && known != .full)
      || (level == nil && known.rank < fallbackRank)
    return Receipt(registered: registered, migrated: migrated, level: uncertain ? nil : known)
  }

  /// Receipt label when an older host did not confirm the final grant level.
  public static var allowedUnknownLevelLabel: String { ty("Allowed") }
}
