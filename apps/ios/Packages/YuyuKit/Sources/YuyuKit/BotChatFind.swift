import Foundation

/// Resolves which backing session a Bot chat's "Find in session" menu action targets.
public enum BotChatFindTarget {
  /// Returns the session ID for the active Bot chat, or `nil` when the chat is still blank
  /// and has no backing session yet.
  public static func sessionId(
    bot: BotView,
    hostId: String,
    requestedChatId: String,
    allowDefaultFallback: Bool,
    firstSendState: BotFirstMessageState
  ) -> String? {
    let resolved = BotChatResolution.resolve(
      bot: bot,
      hostId: hostId,
      requestedChatId: requestedChatId,
      allowDefaultFallback: allowDefaultFallback,
      firstSendState: firstSendState
    )
    guard let sessionId = resolved.sessionId, !sessionId.isEmpty else { return nil }
    return sessionId
  }
}

/// The entry and optional host thread position that in-session find jumps to.
public struct SessionFindTarget: Equatable, Hashable, Sendable {
  public var entryId: String
  public var pos: Int?

  public init(entryId: String, pos: Int? = nil) {
    self.entryId = entryId
    self.pos = pos
  }
}

/// Shared in-session search state used by normal sessions and Bot chats.
/// Matches are ordered oldest first; `index == 0` selects the newest match, stepping earlier with `+1`.
public struct SessionFindEngine: Equatable, Sendable {
  public private(set) var matches: [String] = []
  public var index: Int = 0
  public private(set) var capped: Bool = false
  public private(set) var loadedOnly = false
  public private(set) var positions: [String: Int] = [:]

  public init() {}

  public func position(of entryId: String) -> Int? { positions[entryId] }

  public var currentEntryId: String? {
    matches.isEmpty ? nil : matches[matches.count - 1 - min(index, matches.count - 1)]
  }

  public var currentTarget: SessionFindTarget? {
    guard let entryId = currentEntryId else { return nil }
    return SessionFindTarget(entryId: entryId, pos: positions[entryId])
  }

  public mutating func clear() {
    matches = []
    index = 0
    capped = false
    loadedOnly = false
    positions = [:]
  }

  /// Steps earlier (`by > 0`) or later (`by < 0`) within the match list and returns the target to jump to.
  @discardableResult
  public mutating func step(_ by: Int) -> SessionFindTarget? {
    guard !matches.isEmpty else { return nil }
    index = max(0, min(matches.count - 1, index + by))
    return currentTarget
  }

  /// Searches `sessionId` via `sessions.find`, falling back to `loadedEntries` when offline or unsupported.
  public mutating func search(
    sessionId: String,
    query: String,
    client: HostClient,
    loadedEntries: [ThreadEntry]
  ) async {
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard words.count >= 2 else {
      clear()
      return
    }
    do {
      let found = try await client.find(sessionId, query: words)
      guard !Task.isCancelled else { return }
      apply(found)
    } catch {
      guard !Task.isCancelled else { return }
      loadedOnly = (error as? HostRequestError)?.unknownMethod != true
      matches = Self.matchLoaded(loadedEntries, query: words)
      positions = [:]
      capped = false
      index = 0
    }
  }

  public mutating func apply(_ found: SessionFind) {
    var seen = Set<String>()
    matches = found.matches.map(\.entryId).filter { seen.insert($0).inserted }
    positions = Dictionary(found.matches.map { ($0.entryId, $0.pos) }, uniquingKeysWith: { first, _ in first })
    capped = found.capped
    loadedOnly = false
    index = 0
  }

  public static func matchLoaded(_ entries: [ThreadEntry], query: String) -> [String] {
    let words = query.lowercased().split(whereSeparator: \.isWhitespace)
    guard !words.isEmpty else { return [] }
    return entries.compactMap { entry in
      let text: String
      switch entry {
      case .user(let user): text = SessionMentions.visibleText(user.content.plainText)
      case .agent(let agent): text = ReplyCard.plain(agent.markdown)
      default: return nil
      }
      let lower = text.lowercased()
      return words.allSatisfy { lower.contains($0) } ? entry.id : nil
    }
  }
}

/// Tracks the currently displayed Bot chat `(hostId, sessionId)` so switching chats, Bots,
/// computers, or leaving the screen closes Find on the previously active session.
public struct BotChatFindLifecycle: Equatable, Sendable {
  public private(set) var activeTarget: RunningNowSessionKey?

  public init(activeTarget: RunningNowSessionKey? = nil) {
    self.activeTarget = activeTarget
  }

  /// Updates the active target and returns the previous target to clear if it changed.
  public mutating func update(hostId: String, sessionId: String?) -> RunningNowSessionKey? {
    let next = sessionId.flatMap { $0.isEmpty ? nil : RunningNowSessionKey(hostId: hostId, sessionId: $0) }
    let previous = activeTarget
    activeTarget = next
    return previous != next ? previous : nil
  }

  /// Clears the active target when leaving the screen and returns the target to close Find on.
  public mutating func leave() -> RunningNowSessionKey? {
    let previous = activeTarget
    activeTarget = nil
    return previous
  }
}

