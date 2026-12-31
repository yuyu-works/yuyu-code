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

  /// The ordinary permanent action migrates a project, but only grants folder access on a folder card.
  public static func permanentAllowTitle(
    for entry: BotTargetAccessEntry, level: BotGrantLevel, preview: BotTargetGrantPreview? = nil
  ) -> String {
    let bot = botNameLabel(entry.botName)
    let target = targetLabel(for: entry)
    let effective: BotGrantLevel
    if let preview, preview.confirms(entry, level: level, register: false) {
      effective = preview.level
    } else {
      effective = level
    }
    switch effective {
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
    promotedProject: Bool = false,
    incompleteRegistration: BotIncompleteRegistration? = nil
  ) -> Receipt {
    let selected = level ?? entry.level
    if incompleteRegistration != nil {
      return Receipt(registered: false, migrated: false, level: selected)
    }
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

  private static func normalizeProjectPath(_ path: String, platform: String) -> String {
    let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
    let loweredPlatform = platform.lowercased()
    if loweredPlatform == "win32" || loweredPlatform == "windows" {
      let backslashed = trimmed.replacingOccurrences(of: "/", with: "\\")
      var stripped = backslashed
      while stripped.hasSuffix("\\") { stripped.removeLast() }
      let base: String
      if stripped.count == 2, stripped.last == ":" {
        base = "\(stripped)\\"
      } else {
        base = stripped.isEmpty ? backslashed : stripped
      }
      return base.lowercased()
    }
    var stripped = trimmed
    while stripped.hasSuffix("/") { stripped.removeLast() }
    if stripped.isEmpty {
      return trimmed.hasPrefix("/") ? "/" : trimmed
    }
    return stripped
  }

  private static func pathLeaf(_ path: String) -> String {
    let parts = path.split(whereSeparator: { $0 == "/" || $0 == "\\" })
    return parts.last.map(String.init) ?? path
  }

  private static func grantLevelName(_ level: BotGrantLevel) -> String {
    switch level {
    case .read: ty("Read only")
    case .write: ty("Read-write files")
    case .commands: ty("Read-write + commands")
    case .full: ty("Full access")
    }
  }

  private static func registrationTargetName(
    for entry: BotTargetAccessEntry,
    projectMode: BotHostProjectMode,
    projectPaths: [String]
  ) -> String {
    let raw: String
    if projectMode == .allProjects {
      let host = entry.hostName.trimmingCharacters(in: .whitespacesAndNewlines)
      let whole = ty("the whole computer")
      raw = host.isEmpty ? whole : "\(host) · \(whole)"
    } else if !projectPaths.isEmpty {
      let requestedKey = entry.requestedProjectPath.map { normalizeProjectPath($0, platform: entry.platform) }
      raw = projectPaths.map { path in
        let key = normalizeProjectPath(path, platform: entry.platform)
        if let matched = entry.availableProjects.first(where: {
          normalizeProjectPath($0.path, platform: entry.platform) == key
        }) {
          let name = matched.name.trimmingCharacters(in: .whitespacesAndNewlines)
          if !name.isEmpty { return name }
        }
        if let requestedName = entry.requestedProjectName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !requestedName.isEmpty,
           entry.requestedProjectPath == path || requestedKey == key
        {
          return requestedName
        }
        return pathLeaf(path)
      }.joined(separator: ", ")
    } else if let name = entry.requestedProjectName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
      raw = name
    } else if let path = entry.requestedProjectPath?.trimmingCharacters(in: .whitespacesAndNewlines), !path.isEmpty {
      raw = pathLeaf(path)
    } else {
      raw = entry.hostName
    }
    return VisibleText.singleLine(raw)
  }

  /// Exact desktop wording for `bot_target_access` outcomes whose project registration could not
  /// be confirmed (`registrationIncomplete == true`). Returns `nil` for normal outcomes.
  public static func registrationReceiptMessage(
    for entry: BotTargetAccessEntry,
    permanent: Bool,
    projectMode: BotHostProjectMode,
    projectPaths: [String],
    level: BotGrantLevel?,
    promotedProject: Bool = false,
    incompleteRegistration: BotIncompleteRegistration?
  ) -> String? {
    guard let incompleteRegistration else { return nil }
    let name = registrationTargetName(for: entry, projectMode: projectMode, projectPaths: projectPaths)
    if let status = incompleteRegistration.status {
      if status.archived {
        return ty("“\(name)” is archived. To show it in the sidebar, restore it from Archived projects in Settings.")
      }
      if let availableLevel = status.availableLevel {
        let levelText = grantLevelName(availableLevel)
        return ty(
          "Couldn’t confirm project registration. The Bot can still access \(name) (\(levelText)). Try adding the project again."
        )
      }
      return ty("Couldn’t confirm project registration. The Bot can’t access \(name) yet. Try adding the project again.")
    }
    let resolved = receipt(
      for: entry, permanent: permanent, level: level, promotedProject: promotedProject,
      incompleteRegistration: incompleteRegistration
    ).level
    let levelText = resolved.map(grantLevelName) ?? ty("Access level unknown. Check on that computer.")
    return ty(
      "The grant for \(name) (\(levelText)) was saved. Project registration and current folder access are unconfirmed."
    )
  }

  /// Receipt label when an older host did not confirm the final grant level.
  public static var allowedUnknownLevelLabel: String { ty("Allowed") }
}
