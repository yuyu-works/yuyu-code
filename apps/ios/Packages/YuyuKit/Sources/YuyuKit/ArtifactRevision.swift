import Foundation

public enum ArtifactRevision: Equatable, Sendable {
  case session(hostId: String, sessionId: String)
  case chat(hostId: String, botId: String, chatId: String)

  public struct Host {
    public var id: String
    public var connected: Bool
    public var personalBotId: String?
    public var bots: [BotView]
    public var requests: [BotRequest]
    public var summaries: [String: SessionSummary]

    public init(
      id: String, connected: Bool, personalBotId: String?, bots: [BotView], requests: [BotRequest],
      summaries: [String: SessionSummary]
    ) {
      self.id = id
      self.connected = connected
      self.personalBotId = personalBotId
      self.bots = bots
      self.requests = requests
      self.summaries = summaries
    }
  }

  public static func prepending(_ quote: String, to draft: String) -> String {
    if draft.isEmpty { return quote }
    return draft.contains(quote) ? draft : quote + "\n" + draft
  }

  /// Look up the original composer without opening a thread or choosing a default chat.
  public static func resolve(
    hostId: String, sessionId: String, assistantBotId: String?, hosts: [Host],
    thread: (String, String) -> SessionView?, homeHost: (BotSessionRef) -> String
  ) -> Self? {
    func available(_ host: Host, _ id: String) -> (SessionSummary, SessionView?)? {
      guard host.connected, !host.id.isEmpty, !id.isEmpty, !id.contains("/"),
        let summary = host.summaries[id], summary.id == id, summary.archivedAt == nil, summary.prepared == nil,
        summary.origin != .subagent, summary.status != .authRequired, !summary.goneWorktreeHidesComposer
      else { return nil }
      // The session screen also hides the composer for children of archived sessions.
      var parent = summary.parentId
      var seen: Set<String> = [id]
      while let parentId = parent, let ancestor = host.summaries[parentId] {
        guard seen.insert(parentId).inserted, ancestor.archivedAt == nil else { return nil }
        parent = ancestor.parentId
      }
      let view = thread(host.id, id)
      guard view?.origin != .subagent, view?.heldOutside != true, view?.status != .starting,
        view?.status != .authRequired
      else { return nil }
      return (summary, view)
    }

    func chatTarget(_ host: Host, botId: String?, sessionId: String?, chatId: String?) -> Self? {
      let raw = sessionId ?? ""
      let chatId = chatId ?? ""
      guard !raw.isEmpty || !chatId.isEmpty else { return nil }
      var match: Self?
      for bot in host.bots where botId == nil || bot.id == botId {
        // Only legacy hosts without a chat list need a synthesized main chat.
        let chats = bot.chats.flatMap { $0.isEmpty ? nil : $0 } ?? bot.allChats
        for chat in chats {
          if !raw.isEmpty && chat.sessionId != raw { continue }
          if !chatId.isEmpty && chat.id != chatId { continue }
          guard match == nil, !chat.archived, !chat.id.isEmpty, !bot.id.isEmpty, let id = chat.sessionId,
            let (summary, view) = available(host, id), !summary.isBotWork,
            view?.origin != .botWork, view?.bot?.role != .work,
            summary.bot == nil || summary.bot?.botId == bot.id, view?.bot == nil || view?.bot?.botId == bot.id,
            (host.personalBotId == bot.id) == (assistantBotId != nil),
            assistantBotId == nil || assistantBotId == bot.id
          else { return nil }
          match = .chat(hostId: host.id, botId: bot.id, chatId: chat.id)
        }
      }
      return match
    }

    guard let host = hosts.first(where: { $0.id == hostId }),
      let (summary, view) = available(host, sessionId)
    else { return nil }
    let ref = summary.bot ?? view?.bot
    if summary.origin == .botWork || view?.origin == .botWork {
      guard assistantBotId == nil, let ref, ref.role == .work, !ref.botId.isEmpty,
        let requestId = ref.requestId, !requestId.isEmpty
      else { return nil }
      let homeId = homeHost(ref)
      // Older dispatches carry a device ID. Accept a learned home only for one matching request.
      let learned = ref.homeHostId.map { !$0.isEmpty && $0 != homeId } ?? false
      var dispatch: (Host, BotRequest)?
      for candidate in hosts where learned || candidate.id == homeId {
        for request in candidate.requests where request.botId == ref.botId && request.id == requestId {
          if learned && (request.targetHostId ?? candidate.id) != hostId { continue }
          guard dispatch == nil else { return nil }
          dispatch = (candidate, request)
        }
      }
      guard let (home, request) = dispatch, home.id == homeId, request.archivedAt == nil,
        request.sessionId == sessionId, (request.targetHostId ?? homeId) == hostId,
        request.source.kind == .main, (request.source.hostId ?? homeId) == homeId
      else { return nil }
      return chatTarget(home, botId: ref.botId, sessionId: request.source.sessionId, chatId: request.source.chatId)
    }
    if assistantBotId != nil || summary.isBotMain || view?.origin == .botMain || ref?.role == .main {
      return chatTarget(host, botId: ref?.botId, sessionId: sessionId, chatId: nil)
    }
    return .session(hostId: hostId, sessionId: sessionId)
  }
}
