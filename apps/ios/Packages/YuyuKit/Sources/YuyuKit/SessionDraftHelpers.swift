import Foundation

/// Resolves the canonical harness name for an agent ID without leaking a user-renamed default
/// agent's display name onto other accounts of the same harness.
public enum AgentHarnessNaming {
  /// Returns the canonical harness name reported by the host (`AgentStatus.harnessName`) when
  /// available, falling back to the legacy default-agent lookup for older hosts.
  public static func resolve(
    agentId: String?,
    agents: [AgentStatus],
    fallbackAgentName: (String?) -> String
  ) -> String {
    guard let agentId else { return fallbackAgentName(nil) }
    if agentId.hasPrefix("external~") {
      return fallbackAgentName(agentId)
    }
    let harness = harnessKey(of: agentId)
    if let exact = nonEmptyTrimmed(agents.first(where: { $0.id == agentId })?.harnessName) {
      return exact
    }
    if let sibling = agents.first(where: {
      ($0.harnessId ?? harnessKey(of: $0.id)) == harness && nonEmptyTrimmed($0.harnessName) != nil
    })?.harnessName,
      let trimmed = nonEmptyTrimmed(sibling)
    {
      return trimmed
    }
    return agents.contains(where: { $0.id == harness }) ? fallbackAgentName(harness) : fallbackAgentName(agentId)
  }

  private static func harnessKey(of agentId: String) -> String {
    String(agentId.prefix { $0 != "~" })
  }

  private static func nonEmptyTrimmed(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    return trimmed
  }
}

/// Pure selection rules for seeding `AgentPanel` on open without flashing another account.
public enum AgentPanelSelection {
  public struct Candidate: Equatable, Sendable {
    public var id: String
    public var requiresOfficialSignIn: Bool

    public init(id: String, requiresOfficialSignIn: Bool = false) {
      self.id = id
      self.requiresOfficialSignIn = requiresOfficialSignIn
    }
  }

  /// Resolves the agent ID that `AgentPanel` should highlight first on open.
  /// When `startsOnOthers` is false (normal model-picker open), always returns `activeAgentId`.
  /// When `startsOnOthers` is true (explicit Switch agent / Pick another flow), chooses the first
  /// other signed-in candidate and falls back to `activeAgentId` when none is available.
  public static func initialAgentId(
    activeAgentId: String,
    startsOnOthers: Bool,
    candidates: [Candidate]
  ) -> String {
    guard startsOnOthers else { return activeAgentId }
    return candidates.first(where: { $0.id != activeAgentId && !$0.requiresOfficialSignIn })?.id ?? activeAgentId
  }

  /// Resolves the session's active agent ID for the composer while preferring the live host
  /// summary's agent ID over a stale cached thread snapshot until the live thread arrives.
  public static func activeSessionAgentId(
    sessionAgentId: String,
    summaryAgentId: String?,
    isConnected: Bool,
    isCachedThread: Bool
  ) -> String {
    guard isConnected, isCachedThread, let summaryAgentId, !summaryAgentId.isEmpty else {
      return sessionAgentId
    }
    return summaryAgentId
  }

  /// True when tapping an already-checked model row on the active agent should only dismiss the
  /// drawer without re-sending: only when the model option actually carries a pending switch.
  /// Without a pending switch, tapping the checked row still runs the normal pick callback so New
  /// Session, sub-session, Bot pre-session, and staged provider-to-official switches keep working.
  public static func shouldDismissPendingModelRepick(
    viewedAgentId: String,
    activeAgentId: String,
    entryId: String,
    chosenId: String,
    modelOption: ConfigOption?
  ) -> Bool {
    viewedAgentId == activeAgentId && entryId == chosenId && modelOption?.pending != nil
  }
}

/// Routing rules for staged agent switches so messages never enter the old agent's queue while a
/// turn is running or waiting on background work.
public enum ComposerStagedSwitchRouting {
  /// True while the underlying agent turn is still open (active execution or waiting on background
  /// tasks), matching host `sessions.switchAgent` busy checks.
  public static func isTurnBusy(isActivelyRunning: Bool, isWaitingBackground: Bool) -> Bool {
    isActivelyRunning || isWaitingBackground
  }

  /// True when a composer send should be held in the local held queue rather than dispatched
  /// immediately: offline, behind existing held messages, or carrying a staged switch while the
  /// current turn is still busy.
  public static func shouldHoldSend(
    isConnected: Bool,
    hasHeldMessages: Bool,
    hasStagedSwitch: Bool,
    isActivelyRunning: Bool,
    isWaitingBackground: Bool
  ) -> Bool {
    !isConnected
      || hasHeldMessages
      || (hasStagedSwitch && isTurnBusy(isActivelyRunning: isActivelyRunning, isWaitingBackground: isWaitingBackground))
  }

  /// True when a composer send can invoke `sessions.switchAgent` immediately.
  public static func shouldSwitchImmediately(
    isConnected: Bool,
    hasHeldMessages: Bool,
    hasStagedSwitch: Bool,
    isActivelyRunning: Bool,
    isWaitingBackground: Bool
  ) -> Bool {
    hasStagedSwitch
      && !shouldHoldSend(
        isConnected: isConnected,
        hasHeldMessages: hasHeldMessages,
        hasStagedSwitch: hasStagedSwitch,
        isActivelyRunning: isActivelyRunning,
        isWaitingBackground: isWaitingBackground
      )
  }
}

/// The submitted text stays in the editor until the computer accepts the new session or task.
public enum NewSessionDraftSnapshot {
  public static func matches(
    submittedPrompt: String, currentPrompt: String, attachmentsChanged: Bool
  ) -> Bool {
    currentPrompt == submittedPrompt && !attachmentsChanged
  }
}

/// Pure disambiguation, deduplication, and deletion planner for `@` project file/folder mentions.
public enum DraftMentionPlanner {
  public struct ExistingMention: Equatable, Sendable {
    public var id: UUID
    public var projectPath: String?
    public var path: String?
    public var token: String?
    public var name: String
    public var isFolder: Bool
    public var isTextPaste: Bool
    public var isFailed: Bool

    public init(
      id: UUID,
      projectPath: String? = nil,
      path: String? = nil,
      token: String? = nil,
      name: String,
      isFolder: Bool,
      isTextPaste: Bool = false,
      isFailed: Bool = false
    ) {
      self.id = id
      self.projectPath = projectPath
      self.path = path
      self.token = token
      self.name = name
      self.isFolder = isFolder
      self.isTextPaste = isTextPaste
      self.isFailed = isFailed
    }
  }

  /// Normalizes path separators and strips leading `./` and trailing `/`.
  public static func normalizePath(_ raw: String) -> String {
    var path = raw.replacingOccurrences(of: "\\", with: "/")
    while path.hasPrefix("./") {
      path.removeFirst(2)
    }
    while path.count > 1, path.hasSuffix("/") {
      path.removeLast()
    }
    if path == "/" { return "" }
    return path
  }

  /// Returns the final segment (filename or folder name) of a normalized path.
  public static func basename(of path: String) -> String {
    let normalized = normalizePath(path)
    guard let slash = normalized.lastIndex(of: "/") else { return normalized }
    return String(normalized[normalized.index(after: slash)...])
  }

  /// Recovers a relative path from a disambiguated mention token such as `@a/readme.md` or `@a/docs/`.
  public static func inferredPath(fromMention token: String?) -> String? {
    guard let token, token.hasPrefix("@") else { return nil }
    let stripped = normalizePath(String(token.dropFirst()))
    return stripped.contains("/") ? stripped : nil
  }

  /// Returns the display name stored on `DraftAttachment.name` (without a folder's trailing `/`).
  public static func displayName(insertedName: String, folder: Bool) -> String {
    if folder, insertedName.hasSuffix("/") {
      return String(insertedName.dropLast())
    }
    return insertedName
  }

  /// Finds an already-attached active mention matching the exact `(projectPath, path, folder)` key
  /// so mentioning the same file twice reuses its single host attachment and token.
  public static func matchingActiveMention(
    projectPath: String,
    path: String,
    folder: Bool,
    existing: [ExistingMention]
  ) -> (id: UUID, insertedName: String)? {
    let normalizedProject = normalizePath(projectPath)
    let normalizedPath = normalizePath(path)
    guard !normalizedPath.isEmpty else { return nil }
    for item in existing where !item.isFailed && !item.isTextPaste && item.isFolder == folder {
      guard
        matchesSamePath(
          item: item, normalizedProject: normalizedProject, normalizedPath: normalizedPath)
      else { continue }
      if let token = item.token, token.hasPrefix("@") {
        let name = String(token.dropFirst())
        if !name.isEmpty {
          return (item.id, name)
        }
      }
    }
    return nil
  }

  /// Returns IDs of failed attachments matching the exact `(projectPath, path, folder)` key so
  /// re-mentioning replaces the failed attempt cleanly.
  public static func matchingFailedMentionIds(
    projectPath: String,
    path: String,
    folder: Bool,
    existing: [ExistingMention]
  ) -> [UUID] {
    let normalizedProject = normalizePath(projectPath)
    let normalizedPath = normalizePath(path)
    guard !normalizedPath.isEmpty else { return [] }
    return existing.compactMap { item in
      guard item.isFailed, !item.isTextPaste, item.isFolder == folder else { return nil }
      return matchesSamePath(item: item, normalizedProject: normalizedProject, normalizedPath: normalizedPath)
        ? item.id : nil
    }
  }

  /// Computes the text inserted after `@` when choosing a project file or folder:
  /// - Uses bare basename when unambiguous across known peers and existing draft attachments.
  /// - Disambiguates with the full relative path whenever another file/folder shares the same
  ///   basename (case-insensitive) or another attachment would otherwise receive the same token.
  public static func insertName(
    path: String,
    folder: Bool,
    peerPaths: [String],
    existing: [ExistingMention]
  ) -> String {
    let normalized = normalizePath(path)
    let suffix = folder ? "/" : ""
    guard !normalized.isEmpty else { return FilePath.name(path) + suffix }

    let base = basename(of: normalized)
    let baseKey = base.lowercased()

    var hasCollision = false
    for peer in peerPaths {
      let normalizedPeer = normalizePath(peer)
      guard !normalizedPeer.isEmpty, normalizedPeer != normalized else { continue }
      if basename(of: normalizedPeer).lowercased() == baseKey {
        hasCollision = true
        break
      }
    }

    if !hasCollision {
      for item in existing where !item.isTextPaste && item.isFolder == folder {
        if let rawItemPath = item.path {
          let itemPath = normalizePath(rawItemPath)
          if itemPath == normalized {
            if let token = item.token, token.dropFirst().dropLast(folder ? 1 : 0).contains("/") {
              hasCollision = true
              break
            }
            continue
          }
          if basename(of: itemPath).lowercased() == baseKey {
            hasCollision = true
            break
          }
        } else {
          let candidate = normalizePath(item.token.map { String($0.dropFirst()) } ?? item.name)
          if candidate != normalized && basename(of: candidate).lowercased() == baseKey {
            hasCollision = true
            break
          }
        }
      }
    }

    var candidate = (hasCollision ? normalized : base) + suffix
    // An exact match was reused before asking for a new name. Other projects and older
    // drafts can still own the same relative path, so keep each token independently removable.
    let tokens = Set(existing.filter { !$0.isTextPaste && $0.isFolder == folder }.compactMap(\.token))
    if tokens.contains("@" + candidate) {
      candidate = normalized + suffix
      while tokens.contains("@" + candidate) { candidate = "./" + candidate }
    }
    return candidate
  }

  /// Returns the IDs of mention attachments to remove for `text`:
  /// - Removes every attachment whose token no longer appears whole-word in `text`.
  /// - When multiple distinct attachments share a legacy identical token, keeps at most as many
  ///   leading attachments as whole-word occurrences remain in `text`.
  public static func idsToRemove<ID: Hashable>(
    mentions: [(id: ID, token: String)],
    in text: String
  ) -> [ID] {
    guard !mentions.isEmpty else { return [] }
    var grouped: [String: [ID]] = [:]
    var order: [String] = []
    for entry in mentions {
      if grouped[entry.token] == nil { order.append(entry.token) }
      grouped[entry.token, default: []].append(entry.id)
    }
    var removed: [ID] = []
    for token in order {
      guard let ids = grouped[token] else { continue }
      let occurrences = PlainTextStylePlanner.wholeWordRanges(of: [token], in: text).count
      if occurrences == 0 {
        removed.append(contentsOf: ids)
      } else if ids.count > occurrences {
        removed.append(contentsOf: ids.dropFirst(occurrences))
      }
    }
    return removed
  }

  private static func matchesSamePath(
    item: ExistingMention,
    normalizedProject: String,
    normalizedPath: String
  ) -> Bool {
    guard let rawPath = item.path else { return false }
    let itemPath = normalizePath(rawPath)
    guard itemPath == normalizedPath else { return false }
    guard let rawProject = item.projectPath, !normalizedProject.isEmpty else { return false }
    return normalizePath(rawProject) == normalizedProject
  }
}
