import Observation

/// Neither a batch check nor its answer may wait for a new connection.
enum BatchAnswerScope {
  @TaskLocal static var active = false
}

@MainActor @Observable
public final class OverviewAnswerBatch: Identifiable {
  public enum State { case current, gone, skipped }

  public struct Row {
    public let hostId: String
    public let computer: String
    public let sessionId: String
    public let title: String
    public let folder: String?
    public let tool: ToolEntry
    let client: HostClient
    let check: @MainActor () -> State
    let refresh: @MainActor () -> Void

    public init(
      hostId: String, computer: String, sessionId: String, title: String, folder: String?, tool: ToolEntry,
      client: HostClient, check: @escaping @MainActor () -> State, refresh: @escaping @MainActor () -> Void
    ) {
      self.hostId = hostId
      self.computer = computer
      self.sessionId = sessionId
      self.title = title
      self.folder = folder
      self.tool = tool
      self.client = client
      self.check = check
      self.refresh = refresh
    }

    func option(allow: Bool) -> PendingPermission.Option? {
      tool.permission?.options.first {
        $0.kind == (allow ? .allowOnce : .rejectOnce)
          && $0.id != kettuAllowSessionOptionId && $0.id != kettuAllowBotMcpOptionId
      }
    }
  }

  public struct Summary {
    public let allow: Bool
    public fileprivate(set) var sent = 0
    public fileprivate(set) var gone = 0
    public fileprivate(set) var skipped = 0
    public fileprivate(set) var failed = 0
  }

  public let rows: [Row]
  public private(set) var selected: Set<Int> = []
  public private(set) var pending: Bool?
  public private(set) var busy = false
  public private(set) var result: Summary?

  private init(_ rows: [Row]) { self.rows = rows }

  /// A page owns the exact requests shown when the menu opened. No live list can replace a row.
  public static func open(_ candidates: [Row]) -> OverviewAnswerBatch? {
    let rows = candidates.filter {
      $0.tool.isBatchSafePermission(folder: $0.folder) && $0.option(allow: true) != nil
        && $0.check() == .current
    }
    return rows.count >= 2 ? OverviewAnswerBatch(rows) : nil
  }

  public func toggle(_ index: Int) {
    guard !busy, pending == nil, result == nil, rows.indices.contains(index) else { return }
    if !selected.insert(index).inserted { selected.remove(index) }
  }

  public func ask(allow: Bool) {
    guard !busy, pending == nil, result == nil, !selected.isEmpty else { return }
    pending = allow
  }

  public func cancel() { pending = nil }

  public func confirm(inFlight: InFlightAnswers, authorize: @MainActor () async -> Bool) async {
    guard let allow = pending, !busy else { return }
    busy = true
    pending = nil
    defer { busy = false }
    if allow, !(await authorize()) { return }
    var summary = Summary(allow: allow)
    for index in selected.sorted() {
      let row = rows[index]
      guard let requestId = row.tool.permission?.requestId, let option = row.option(allow: allow),
        let finish = inFlight.begin(host: row.hostId, session: row.sessionId, target: .request(requestId))
      else {
        summary.skipped += 1
        continue
      }
      defer {
        finish()
        row.refresh()
      }
      do {
        let state = try await BatchAnswerScope.$active.withValue(true) {
          try await Self.send(row, requestId: requestId, optionId: option.id)
        }
        switch state {
        case .current: summary.sent += 1
        case .gone: summary.gone += 1
        case .skipped: summary.skipped += 1
        }
      } catch let error as HostRequestError where error.code == "not_found" {
        summary.gone += 1
      } catch {
        summary.failed += 1
      }
    }
    result = summary
  }

  private static func send(_ row: Row, requestId: String, optionId: String) async throws -> State {
    let before = row.check()
    guard before == .current else { return before }
    let latest = try await row.client.requests(row.sessionId)
    let after = row.check()
    guard after == .current else { return after }
    let entries = latest.entries.map { ThreadEntry(json: $0) }
    guard let entry = entries.first(where: { $0.id == row.tool.id }) else { return .gone }
    let tool: ToolEntry
    switch entry {
    case .tool(let value): tool = value
    case .botWorkRequest(let work) where work.waits && !work.lacksEditChanges: tool = work.syntheticToolEntry
    default: return .skipped
    }
    guard tool == row.tool, tool.isBatchSafePermission(folder: row.folder) else { return .skipped }
    try await row.client.respondToPermission(row.sessionId, requestId: requestId, optionId: optionId)
    return .current
  }
}
