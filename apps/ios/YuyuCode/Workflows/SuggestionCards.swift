import Observation
import SwiftUI
import YuyuKit

/// What a tool a card names still needs before Start.
enum SuggestedToolState {
  /// Kept and on: nothing to say about it.
  case ready
  case connected
  case signIn
  case keys
  case unchecked
  /// Start installs it.
  case atStart

  /// Start can go: what it needs is in place, or Start puts it there.
  var blocks: Bool { self == .signIn || self == .keys }
}

/// The workflow cards one session's agent left, as the host keeps them: read when the session
/// shows, and kept current from `workflows.suggestion` events and each connection while it does.
/// A host before the cards answers `unknown_method`, and the thread then draws the calls as it did.
@Observable
@MainActor
final class SuggestionCards {
  let host: HostModel
  let sessionId: String
  private(set) var cards: [String: YuyuKit.WorkflowSuggestion] = [:]
  private(set) var loaded = false
  /// The host keeps no cards, so the thread reads the tool calls themselves.
  private(set) var unsupported = false
  /// What the host keeps of the Marketplace and its servers' sign-ins, read once a card names a
  /// tool, for what each tool still needs.
  private(set) var kept: MarketSettings?
  private(set) var connections: [String: MarketConnection] = [:]
  private(set) var connectionsLoaded = false
  @ObservationIgnored private var followers = 0
  @ObservationIgnored private var following: Task<Void, Never>?
  @ObservationIgnored private var toolsLoadTask: Task<Void, Never>?
  @ObservationIgnored private var toolsLoadGeneration: UInt64 = 0
  @ObservationIgnored private var toolsLoadIncludesSignIn = false

  /// 按 HostModel 弱键隔离并限制最近缓存会话数，避免永久持有已解绑主机与历史会话导致内存泄漏。
  private final class HostBucket {
    var bySession: [String: SuggestionCards] = [:]
    var order: [String] = []
  }

  private static let buckets = NSMapTable<HostModel, HostBucket>.weakToStrongObjects()
  private static let maxSessionsPerHost = 32

  /// The session's cards, the same for every view of it.
  static func of(_ host: HostModel, session sessionId: String) -> SuggestionCards {
    let bucket =
      buckets.object(forKey: host)
      ?? {
        let created = HostBucket()
        buckets.setObject(created, forKey: host)
        return created
      }()
    if let existing = bucket.bySession[sessionId] {
      bucket.order.removeAll { $0 == sessionId }
      bucket.order.append(sessionId)
      return existing
    }
    let cards = SuggestionCards(host: host, sessionId: sessionId)
    bucket.bySession[sessionId] = cards
    bucket.order.append(sessionId)
    while bucket.order.count > maxSessionsPerHost {
      let evicted = bucket.order.removeFirst()
      bucket.bySession.removeValue(forKey: evicted)
    }
    return cards
  }

  private init(host: HostModel, sessionId: String) {
    self.host = host
    self.sessionId = sessionId
  }

  func card(_ id: String) -> YuyuKit.WorkflowSuggestion? { cards[id] }

  /// Keeps the cards current while the calling view shows.
  func follow() async {
    followers += 1
    if following == nil {
      following = Task { [weak self] in await self?.run() }
    }
    while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
    followers -= 1
    if followers == 0 {
      following?.cancel()
      following = nil
    }
  }

  private func run() async {
    let updates = host.updates()
    await load()
    for await update in updates {
      switch update {
      case .connected, .resumed, .foreground: await load()
      case .event(let json):
        if let card = YuyuKit.WorkflowSuggestion(event: json), card.sessionId == sessionId {
          receive(card)
        } else if let change = MarketConnectionChange(event: json), change.updatesConnection {
          connections[change.serverId] = change.connection
        } else if json["type"]?.stringValue == "settings.changed",
          let settings = try? (json["settings"]?["marketplace"] ?? .null).decode(as: MarketSettings.self)
        {
          kept = settings
        }
      default: break
      }
    }
  }

  func load() async {
    guard host.state.isConnected, !unsupported else { return }
    do {
      let list = try await host.client.workflowSuggestions(sessionId)
      cards = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
      await loadTools()
    } catch let error as HostRequestError where error.unknownMethod {
      unsupported = true
    } catch {
      // The cards read last stay; the next connection reads them again.
    }
    loaded = true
  }

  /// Reads what the waiting cards' tools stand on, the sign-ins only when one needs them.
  func loadTools() async {
    guard host.state.isConnected else { return }
    let open = cards.values.filter { $0.answer == .waiting && !$0.tools.isEmpty }
    guard !open.isEmpty else { return }
    let needsSignIn = SuggestionToolLoadPolicy.needsSignInConnections(in: open)
    if let existing = toolsLoadTask {
      if !needsSignIn || toolsLoadIncludesSignIn {
        await existing.value
        return
      }
      await existing.value
      guard host.state.isConnected else { return }
      if let followUp = toolsLoadTask, toolsLoadIncludesSignIn {
        await followUp.value
        return
      }
    }
    let currentOpen = cards.values.filter { $0.answer == .waiting && !$0.tools.isEmpty }
    guard !currentOpen.isEmpty else { return }
    let includeSignIn = SuggestionToolLoadPolicy.needsSignInConnections(in: currentOpen)
    toolsLoadGeneration &+= 1
    let generation = toolsLoadGeneration
    toolsLoadIncludesSignIn = includeSignIn
    let task = Task { [weak self] in
      guard let self else { return }
      if let read = try? await host.client.marketplace() { kept = read }
      if includeSignIn, let read = try? await host.client.marketConnections() {
        connections = read
        connectionsLoaded = true
      }
    }
    toolsLoadTask = task
    await task.value
    if toolsLoadGeneration == generation {
      toolsLoadTask = nil
      toolsLoadIncludesSignIn = false
    }
  }

  /// Ensures Marketplace and sign-in connection state are loaded for a waiting card with tools.
  func ensureToolsLoaded(for card: YuyuKit.WorkflowSuggestion) async {
    guard host.state.isConnected, card.answer == .waiting, !card.tools.isEmpty else { return }
    let missingMarketplace = kept == nil
    let missingConnections = card.tools.contains { $0.setup == "sign-in" } && !connectionsLoaded
    guard missingMarketplace || missingConnections else { return }
    await loadTools()
  }

  /// Takes the host's answer at once, before its event comes.
  func receive(_ card: YuyuKit.WorkflowSuggestion) {
    let previous = cards[card.id]
    cards[card.id] = card
    if SuggestionToolLoadPolicy.needsToolLoad(
      previous: previous,
      incoming: card,
      hasMarketplace: kept != nil,
      hasConnections: connectionsLoaded
    ) {
      Task { await loadTools() }
    }
  }

  /// Answers a card. Start goes on as the session does: its values but the mode, which Kettu sets
  /// for every step.
  func answer(
    _ card: YuyuKit.WorkflowSuggestion, _ reply: YuyuKit.WorkflowSuggestion.Reply, session: SessionView?
  ) async throws {
    if reply == .start || reply == .save {
      guard await AppLock.mayAllow() else { return }
      guard let current = cards[card.id], current.hash == card.hash else { return }
      switch current.answer {
      case .waiting, .failed: break
      default: return
      }
    }
    var options: [String: ConfigValue] = [:]
    if reply == .start {
      for option in session?.config ?? [] where option.category != .mode { options[option.id] = option.value }
    }
    let updated = try await host.client.answerWorkflowSuggestion(card.id, reply: reply, options: options)
    let previous = cards[updated.id]
    let shouldLoad =
      reply == .reconsider
      ? (updated.answer == .waiting && !updated.tools.isEmpty)
      : SuggestionToolLoadPolicy.needsToolLoad(
        previous: previous,
        incoming: updated,
        hasMarketplace: kept != nil,
        hasConnections: connectionsLoaded)
    cards[updated.id] = updated
    if shouldLoad {
      await loadTools()
    }
  }

  /// Where a tool the card names stands on the host: kept and on, and connected when it signs in.
  func state(of tool: YuyuKit.WorkflowSuggestion.Tool) -> SuggestedToolState {
    let skills = kept?.skills ?? []
    let server = tool.kind == "mcp" ? kept?.workflowServer(tool.ref) : nil
    let skill = skills.first { $0.name == tool.ref } ?? skills.first { $0.id == tool.ref }
    let on = tool.kind == "mcp" ? server?.on == true : skill?.on == true
    if on, let server {
      switch server.missingRequiredInputs(in: MarketplaceModel.of(host).keys) {
      case true?: return .keys
      case nil: return .unchecked
      case false?: break
      }
    }
    var connected = false
    if let server, case .connected = connections[server.id] { connected = true }
    switch tool.setup {
    case "sign-in": return on && connected ? .connected : .signIn
    case "keys": return on ? .ready : .keys
    default: return on ? .ready : .atStart
    }
  }

  /// The card a tool call left: the id Kettu gave back with it, or the one its words name.
  static func cardId(of tool: ToolEntry) -> String? {
    if let id = tool.structured?["suggestion"]?["id"]?.stringValue { return id }
    let text = WorkflowCall.resultText(tool)
    // Asked of every step of the running turn, so the pattern runs only where it can match.
    guard text.contains("wfs-") else { return nil }
    return text.firstMatch(of: cardPattern).map { String($0.output) }
  }

  /// Built once: a regex literal is parsed again each time it is evaluated.
  private static let cardPattern = /\bwfs-[a-z2-7]{12}\b/

  /// The cards the dock holds, at their calls in the thread: waiting or stopped on a failed item, as
  /// the desktop counts them, and starting, which keeps its dock calm until the task started; none
  /// with a message of the user's after it.
  func waiting(in entries: [ThreadEntry]) -> [(tool: ToolEntry, card: YuyuKit.WorkflowSuggestion)] {
    guard !cards.isEmpty else { return [] }
    var found: [(tool: ToolEntry, card: YuyuKit.WorkflowSuggestion)] = []
    for entry in entries {
      switch entry {
      case .user:
        found.removeAll()
      case .tool(let tool):
        guard let id = Self.cardId(of: tool), let card = cards[id], card.purpose != .unknown else { continue }
        switch card.answer {
        case .waiting, .starting, .failed: found.append((tool, card))
        default: break
        }
      default:
        continue
      }
    }
    return found
  }

  /// The workflow that goes with the conversation now: at work, or done while this was archived.
  var runningTask: TaskSummary? {
    WorkflowPlacement.latest(
      host.tasks, source: sessionId, archivedAt: HomeTreeBuilder.archivedAt(sessionId, summaries: host.summaries))
  }
}
