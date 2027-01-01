import Foundation

/// Identifies the specific Bot chat targeted by an empty-chat first-message send or local session fallback.
public struct BotFirstMessageTarget: Equatable, Hashable, Sendable {
  public let hostId: String
  public let botId: String
  public let chatId: String

  /// The local composer key before the host assigns this chat a session.
  public var draftKey: String { "bot-chat/\(botId)/\(chatId)" }

  public init(hostId: String, botId: String, chatId: String) {
    self.hostId = hostId
    self.botId = botId
    self.chatId = chatId
  }
}

/// Identifies the Bot targeted by an in-flight `bots.newChat` request.
public struct BotNewChatTarget: Equatable, Hashable, Sendable {
  public let hostId: String
  public let botId: String

  public init(hostId: String, botId: String) {
    self.hostId = hostId
    self.botId = botId
  }
}

/// Monotonic token binding an in-flight first-message send to its originating chat target and generation.
public struct BotFirstMessageToken: Equatable, Hashable, Sendable {
  public let generation: Int
  public let target: BotFirstMessageTarget
  public let shareGate: ShareRequestGate?

  public init(generation: Int, target: BotFirstMessageTarget, shareGate: ShareRequestGate? = nil) {
    self.generation = generation
    self.target = target
    self.shareGate = shareGate
  }
}

/// Monotonic token binding an in-flight `bots.newChat` request to its originating Bot target and generation.
public struct BotNewChatToken: Equatable, Hashable, Sendable {
  public let generation: Int
  public let target: BotNewChatTarget

  public init(generation: Int, target: BotNewChatTarget) {
    self.generation = generation
    self.target = target
  }
}

/// Guards empty Bot chat first-message sends and `bots.newChat` transitions with `(hostId, botId, chatId)`
/// identity checks and monotonic generations so late responses from switched-away or superseded requests
/// never pollute another empty chat's session, draft, error banner, or sending indicator.
public struct BotFirstMessageState: Equatable, Sendable {
  private struct ScopedValue: Equatable, Sendable {
    let target: BotFirstMessageTarget
    let value: String
  }

  /// Active chat target currently displayed by the view.
  public private(set) var currentTarget: BotFirstMessageTarget
  /// Monotonic counter incremented on every context switch and every new first-message send.
  public private(set) var sendGeneration = 0
  /// Monotonic counter incremented on every `bots.newChat` start and context switch.
  public private(set) var newChatGeneration = 0
  /// Currently active first-message request, if any.
  public private(set) var inFlightSend: BotFirstMessageToken?
  /// Currently active `bots.newChat` request, if any.
  public private(set) var inFlightNewChat: BotNewChatToken?

  private var activeSession: ScopedValue?
  private var lastError: ScopedValue?
  public private(set) var retry: Retry?

  /// A retry checks exactly one unanswered message before the editor gives up its files.
  public struct Retry: Equatable, Sendable {
    private let id = UUID()
    public let target: BotFirstMessageTarget
    public let pending: PendingSend
    public let options: String
    public let starter: String?
    public let connection: Int

    public enum Decision: Sendable, Equatable {
      case arrived, processing, confirm, reuse, unavailable
    }

    public func check(with client: HostClient, expired: Bool, legacyMain: Bool = false) async -> Decision {
      do {
        switch try await client.sendReceipt(pending.requestId, to: pending.scope) {
        case .sent: return .arrived
        case .processing: return .processing
        case .unknown: return .confirm
        case .notFound:
          // Only an identical retry with a working idempotency key can reuse the request.
          return !legacyMain && !expired && pending.options == options ? .reuse : .confirm
        }
      } catch let error as HostRequestError where error.isMethodUnavailable {
        return .confirm
      } catch {
        return expired || legacyMain ? .confirm : .unavailable
      }
    }
  }

  public mutating func beginRetry(
    for target: BotFirstMessageTarget, pending: PendingSend, message: String, start: BotChatStart?,
    starter: String? = nil, connection: Int
  ) -> Retry? {
    guard retry == nil, currentTarget == target, !isSending(for: target), pending.unsure,
      pending.scope == target.botId, pending.message == message
    else { return nil }
    let check = Retry(
      target: target, pending: pending, options: PendingSend.fingerprint(start),
      starter: starter, connection: connection)
    retry = check
    lastError = nil
    return check
  }

  public mutating func cancelRetry(_ check: Retry) {
    guard retry == check else { return }
    retry = nil
  }

  public init(target: BotFirstMessageTarget) {
    self.currentTarget = target
  }

  /// Whether a first-message send is currently in flight for `target`.
  public func isSending(for target: BotFirstMessageTarget) -> Bool {
    inFlightSend?.target == target
  }

  /// Whether a `bots.newChat` request is currently in flight for `target`.
  public func isCreatingChat(for target: BotNewChatTarget) -> Bool {
    inFlightNewChat?.target == target
  }

  /// Local fallback `sessionId` recorded after a current first-message send succeeded for `target`.
  public func activeSessionId(for target: BotFirstMessageTarget) -> String? {
    guard let activeSession, activeSession.target == target else { return nil }
    return activeSession.value
  }

  /// Current send error scoped to `target`.
  public func sendError(for target: BotFirstMessageTarget) -> String? {
    guard let lastError, lastError.target == target else { return nil }
    return lastError.value
  }

  /// Resolves the session to display for `target`, falling back to the target-scoped local session ID
  /// only when neither the chat snapshot nor the default main session already supplies one.
  public func resolvedSessionId(
    chatSessionId: String?,
    isDefaultChat: Bool,
    mainSessionId: String?,
    for target: BotFirstMessageTarget
  ) -> String? {
    if let sid = chatSessionId, !sid.isEmpty { return sid }
    if isDefaultChat, let mainId = mainSessionId, !mainId.isEmpty { return mainId }
    return activeSessionId(for: target)
  }

  /// Explicit navigation/switch to `target` (chat switcher, new chat, column sheet, or route change).
  /// Always advances generations and invalidates any in-flight first-message send and `bots.newChat`
  /// request, even when `target` has the same chat ID (e.g. `bots.newChat` reusing an empty slot or
  /// switching away and back).
  public mutating func switchTarget(to target: BotFirstMessageTarget) {
    currentTarget = target
    sendGeneration += 1
    newChatGeneration += 1
    retry = nil
    inFlightSend = nil
    inFlightNewChat = nil
    activeSession = nil
    lastError = nil
  }

  /// Passively reconciles `currentTarget` when the resolved chat changes outside an explicit switch
  /// (for example, the active chat was deleted remotely and fell back to the bot's default chat).
  /// No-ops when `target` already matches `currentTarget`.
  public mutating func syncTarget(to target: BotFirstMessageTarget) {
    guard target != currentTarget else { return }
    let botChanged = target.hostId != currentTarget.hostId || target.botId != currentTarget.botId
    currentTarget = target
    sendGeneration += 1
    retry = nil
    inFlightSend = nil
    activeSession = nil
    lastError = nil
    if botChanged {
      newChatGeneration += 1
      inFlightNewChat = nil
    }
  }

  /// Validate the explicit pick against the latest host snapshot before the editor releases any files.
  public mutating func beginFirstMessage(
    for target: BotFirstMessageTarget, bot: BotView, start: BotChatStart?, hostVersion: String?,
    agentOptions: [AgentOptions], modeOptionId: String?, message: String, after pending: PendingSend?,
    modeError: String, items: [SessionDraft.Item] = [], checked: Retry? = nil, confirmed: Bool = false,
    shareGate: @autoclosure () -> ShareRequestGate? = nil
  ) -> (BotFirstMessageToken, PendingSend)? {
    guard target.botId == bot.id, !isSending(for: target) else { return nil }
    let options = PendingSend.fingerprint(start)
    let awaiting = pending?.unsure == true && pending?.scope == bot.id && pending?.message == message
    guard retry == checked else { return nil }
    if let checked {
      retry = nil
      guard awaiting, checked.target == target, checked.pending == pending, checked.options == options else {
        return nil
      }
    }
    let replacing = checked != nil && confirmed
    if awaiting && pending?.options != options && !replacing { return nil }
    if let mode = start?.mode, !mode.isEmpty {
      let chat = bot.chat(id: target.chatId)
      let limit = chat?.isOutsideGroup == true ? bot.effectiveChatLevel(for: chat) : .full
      let agent = start?.agentId ?? bot.agentId
      let normalized = BotPermissionMode.normalizedPick(agentId: agent, mode: mode, hostVersion: hostVersion)
      let entries = agentOptions.filter { $0.agentId == agent }
      guard chat != nil || target.chatId == "main", entries.count == 1,
        let option = entries[0].config.first(where: { $0.category == .mode && !$0.isBoolean }),
        option.id == modeOptionId, option.takes(.string(normalized)),
        BotPermissionMode.isAllowed(agentId: agent, mode: normalized, ceiling: limit, hostVersion: hostVersion)
      else {
        lastError = ScopedValue(target: target, value: modeError)
        return nil
      }
    }
    guard let token = beginSend(for: target, items: items, shareGate: shareGate()) else { return nil }
    return (
      token, PendingSend.next(after: replacing ? nil : pending, scope: bot.id, message: message, options: options)
    )
  }

  /// Starts a first-message send for `target`, returning its monotonic token.
  /// Bind uploaded shares to this sign-in before the draft is flushed or the request can suspend.
  public mutating func beginSend(
    for target: BotFirstMessageTarget, items: [SessionDraft.Item] = [],
    shareGate: @autoclosure () -> ShareRequestGate? = nil
  ) -> BotFirstMessageToken? {
    if inFlightSend?.target == target {
      return nil
    }
    let files = items.compactMap(\.sharedFile)
    let gate = files.isEmpty ? nil : shareGate()
    if !files.isEmpty {
      guard let gate, gate.isValid, files.allSatisfy({ $0.belongs(to: gate.owner?.id) }) else { return nil }
    }
    currentTarget = target
    sendGeneration += 1
    let token = BotFirstMessageToken(generation: sendGeneration, target: target, shareGate: gate)
    inFlightSend = token
    // Sending in this chat supersedes any earlier pending new-chat jump.
    if inFlightNewChat != nil {
      newChatGeneration += 1
      inFlightNewChat = nil
    }
    activeSession = nil
    lastError = nil
    return token
  }

  /// Applies a successful first-message response if `token` still matches both the active request
  /// generation and the currently displayed chat target.
  @discardableResult
  public mutating func completeSend(_ token: BotFirstMessageToken, sessionId: String) -> Bool {
    guard inFlightSend == token, currentTarget == token.target else {
      return false
    }
    inFlightSend = nil
    lastError = nil
    guard token.shareGate?.isValid != false else { return false }
    activeSession = sessionId.isEmpty ? nil : ScopedValue(target: token.target, value: sessionId)
    return true
  }

  /// Applies a failed first-message response if `token` still matches both the active request
  /// generation and the currently displayed chat target.
  @discardableResult
  public mutating func failSend(_ token: BotFirstMessageToken, message: String?) -> Bool {
    guard inFlightSend == token, currentTarget == token.target else {
      return false
    }
    inFlightSend = nil
    guard token.shareGate?.isValid != false else { return false }
    if let message, !message.isEmpty {
      lastError = ScopedValue(target: token.target, value: message)
    } else {
      lastError = nil
    }
    return true
  }

  /// Starts a `bots.newChat` request for `target`, returning its monotonic token.
  /// Returns `nil` if a `bots.newChat` request is already in flight for the same `target`.
  public mutating func beginNewChat(for target: BotNewChatTarget) -> BotNewChatToken? {
    if inFlightNewChat?.target == target {
      return nil
    }
    newChatGeneration += 1
    let token = BotNewChatToken(generation: newChatGeneration, target: target)
    inFlightNewChat = token
    return token
  }

  /// Validates and consumes a successful `bots.newChat` response if `token` is still current
  /// for the active `(hostId, botId)` and was not invalidated by a subsequent chat/bot/host switch
  /// or a new send.
  @discardableResult
  public mutating func completeNewChat(_ token: BotNewChatToken) -> Bool {
    guard
      inFlightNewChat == token,
      currentTarget.hostId == token.target.hostId,
      currentTarget.botId == token.target.botId
    else {
      return false
    }
    inFlightNewChat = nil
    return true
  }

  /// Validates and consumes a failed `bots.newChat` response if `token` is still current.
  @discardableResult
  public mutating func failNewChat(_ token: BotNewChatToken) -> Bool {
    guard
      inFlightNewChat == token,
      currentTarget.hostId == token.target.hostId,
      currentTarget.botId == token.target.botId
    else {
      return false
    }
    inFlightNewChat = nil
    return true
  }
}

/// Pure resolution of the active `BotChat`, target chat ID, default-chat status, and displayed
/// session ID for `BotChatView`.
///
/// Protects newly started empty Bot chats against two races that could hide or replace the
/// empty-chat composer:
/// 1. Explicit non-`"main"` chat IDs temporarily absent from a stale `BotView` snapshot stay on
///    their own empty target instead of silently falling back to `bot.defaultChat`.
/// 2. Explicit empty multi-chat records (`kind != .main`, or a `mainSessionId` already owned by an
///    archived or different chat) never inherit a stale `bot.mainSessionId`.
public struct BotChatResolution: Equatable, Sendable {
  /// The resolved `BotChat` from `bot.allChats`, or `nil` when an explicit non-`"main"` chat ID
  /// is pending snapshot catch-up.
  public let chat: BotChat?
  /// Effective chat ID used for `BotFirstMessageTarget` and `bots.sendChat`.
  public let effectiveChatId: String
  /// Whether this resolved chat is the Bot's current default chat.
  public let isDefaultChat: Bool
  /// Session ID to present in `SessionScreen`, or `nil` when the empty-chat composer must show.
  public let sessionId: String?

  public init(
    chat: BotChat?,
    effectiveChatId: String,
    isDefaultChat: Bool,
    sessionId: String?
  ) {
    self.chat = chat
    self.effectiveChatId = effectiveChatId
    self.isDefaultChat = isDefaultChat
    self.sessionId = sessionId
  }

  public static func resolve(
    bot: BotView,
    hostId: String,
    requestedChatId: String,
    allowDefaultFallback: Bool,
    firstSendState: BotFirstMessageState
  ) -> BotChatResolution {
    let exactChat = bot.chat(id: requestedChatId)
    let canFallBackToDefault =
      requestedChatId.isEmpty || requestedChatId == "main" || allowDefaultFallback
    let resolvedChat: BotChat? =
      if let exactChat {
        exactChat
      } else if canFallBackToDefault {
        bot.defaultChat ?? bot.allChats.first
      } else {
        nil
      }

    let effectiveChatId = resolvedChat?.id ?? requestedChatId
    let isDefaultChat: Bool =
      if let resolvedChat {
        bot.isDefaultChat(resolvedChat)
      } else if canFallBackToDefault {
        requestedChatId == (bot.defaultChat?.id ?? "main")
      } else {
        false
      }

    let target = BotFirstMessageTarget(hostId: hostId, botId: bot.id, chatId: effectiveChatId)
    let legacyMainSessionId = Self.legacyFallbackMainSessionId(
      bot: bot,
      resolvedChat: resolvedChat,
      isDefaultChat: isDefaultChat
    )
    let sessionId = firstSendState.resolvedSessionId(
      chatSessionId: resolvedChat?.sessionId,
      isDefaultChat: isDefaultChat,
      mainSessionId: legacyMainSessionId,
      for: target
    )

    return BotChatResolution(
      chat: resolvedChat,
      effectiveChatId: effectiveChatId,
      isDefaultChat: isDefaultChat,
      sessionId: sessionId
    )
  }

  /// Permits `bot.mainSessionId` as a fallback only for legacy pre-multi-chat payloads or an
  /// unassigned `kind == .main` default slot whose `mainSessionId` is not owned by another chat.
  private static func legacyFallbackMainSessionId(
    bot: BotView,
    resolvedChat: BotChat?,
    isDefaultChat: Bool
  ) -> String? {
    guard isDefaultChat else { return nil }
    let rawChats = bot.chats ?? []
    guard let legacyMain = bot.legacyUnassignedMainSessionId(in: rawChats) else { return nil }
    if let resolvedChat {
      // Explicit `.user` or `.channel` empty chats (such as chats returned by `bots.newChat`)
      // must never inherit `bot.mainSessionId`, even when they are the Bot's default chat.
      guard resolvedChat.kind == .main else { return nil }
    }
    return legacyMain
  }
}
