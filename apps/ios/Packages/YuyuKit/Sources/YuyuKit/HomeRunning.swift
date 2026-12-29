/// Where each item in Overview's deduplicated Running now list belongs on Home.
/// Row IDs are qualified by computer, as on Home. Scope and folds only change which
/// of these rows are drawn, never which computer owns the work.
public struct HomeRunning: Equatable, Sendable {
  public enum Item: Sendable {
    case node(String)
    case chat(bot: String, id: String)
    case work(bot: String, target: String, session: String?, title: String, updatedAt: Double)
    case unlisted
  }

  public struct ProjectWork: Equatable, Sendable {
    public let title: String
    public let updatedAt: Double
  }

  public struct Bot: Equatable, Sendable {
    public fileprivate(set) var chats: Set<String> = []
    public fileprivate(set) var work = 0
    /// A dispatch counted under a project still drives the Bot's status and the Running filter.
    public fileprivate(set) var projectWork: ProjectWork?
    public var total: Int { work + chats.count }
    public var isWorking: Bool { total > 0 || projectWork != nil }

    public init() {}
  }

  public let total: Int
  public private(set) var nodes: Set<String> = []
  public private(set) var bots: [String: Bot] = [:]

  /// `away` of the items ran when their computer went offline. They may have ended since, so the
  /// total leaves them out.
  public init(items: [Item], away: Int = 0, hosts: Set<String>, bots: Set<String>, nodes: Set<String>) {
    total = items.count - away
    for item in items {
      switch item {
      case .node(let id):
        if nodes.contains(id) { self.nodes.insert(id) }
      case .chat(let bot, let id):
        if bots.contains(bot) { self.bots[bot, default: Bot()].chats.insert(id) }
      case .work(let bot, let target, let session, let title, let updatedAt):
        guard hosts.contains(target) else { continue }
        if let session, nodes.contains("\(target)/\(session)") {
          self.nodes.insert("\(target)/\(session)")
          // Overview lists the most recent work first.
          if bots.contains(bot), self.bots[bot]?.projectWork == nil {
            self.bots[bot, default: Bot()].projectWork = ProjectWork(title: title, updatedAt: updatedAt)
          }
        } else if bots.contains(bot) {
          self.bots[bot, default: Bot()].work += 1
        }
      case .unlisted: continue
      }
    }
  }
}
