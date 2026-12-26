/// Where each item in Overview's deduplicated Running now list belongs on Home.
/// Row IDs are qualified by computer, as on Home. Scope and folds only change which
/// of these rows are drawn, never which computer owns the work.
public struct HomeRunning: Equatable, Sendable {
  public enum Item: Sendable {
    case node(String)
    case chat(bot: String, id: String)
    case work(bot: String, target: String, session: String?)
    case unlisted
  }

  public struct Bot: Equatable, Sendable {
    public fileprivate(set) var chats: Set<String> = []
    public fileprivate(set) var work = 0
    public var total: Int { work + chats.count }

    public init() {}
  }

  public let total: Int
  public private(set) var nodes: Set<String> = []
  public private(set) var bots: [String: Bot] = [:]

  public init(items: [Item], hosts: Set<String>, bots: Set<String>, nodes: Set<String>) {
    total = items.count
    for item in items {
      switch item {
      case .node(let id):
        if nodes.contains(id) { self.nodes.insert(id) }
      case .chat(let bot, let id):
        if bots.contains(bot) { self.bots[bot, default: Bot()].chats.insert(id) }
      case .work(let bot, let target, let session):
        guard hosts.contains(target) else { continue }
        if let session, nodes.contains("\(target)/\(session)") {
          self.nodes.insert("\(target)/\(session)")
        } else if bots.contains(bot) {
          self.bots[bot, default: Bot()].work += 1
        }
      case .unlisted: continue
      }
    }
  }
}
