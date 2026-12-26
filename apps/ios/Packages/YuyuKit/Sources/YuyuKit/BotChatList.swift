/// The same order in Home, the full list and the chat switcher. Keep the computer's order among
/// waiting or running chats so a streaming answer cannot move a row under the user's finger.
public struct BotChatList: Equatable, Sendable {
  public let mainId: String?
  public let chats: [BotChat]
  public let home: [BotChat]
  public let hiddenRunningCount: Int

  public init(_ bot: BotView, summary: (String) -> SessionSummary?) {
    let mainId = bot.defaultChat?.id
    var main: [BotChat] = []
    var waiting: [BotChat] = []
    var running: [BotChat] = []
    var recent: [(chat: BotChat, unread: Bool, time: Double)] = []
    for chat in bot.allChats where !chat.archived {
      let session = chat.sessionId.flatMap(summary)
      if chat.id == mainId {
        main.append(chat)
      } else if let session, OverviewRunningNowLogic.sessionWaits(session) {
        waiting.append(chat)
      } else if let session, OverviewRunningNowLogic.sessionWorks(session) {
        running.append(chat)
      } else {
        recent.append((chat, session?.attention == .unread, session?.updatedAt ?? chat.updatedAt))
      }
    }
    recent.sort { a, b in a.unread == b.unread ? a.time > b.time : a.unread }
    let beforeRunning = main + waiting
    self.mainId = mainId
    chats = beforeRunning + running + recent.map(\.chat)
    home = Array(chats.prefix(HomeTreeSessionLimiter.defaultMaxShown))
    // The main chat and requests for input can take up every slot on Home.
    hiddenRunningCount = running.dropFirst(max(0, home.count - beforeRunning.count)).count
  }

  /// The switcher is always short, but always shows the open chat when it is in the list.
  public func menu(current: String) -> [BotChat] {
    var shown = home
    if !shown.isEmpty, !shown.contains(where: { $0.id == current }),
      let open = chats.first(where: { $0.id == current })
    {
      shown[shown.count - 1] = open
    }
    return shown
  }
}
