import Foundation
import Observation

/// Neither a batch check nor its answer may wait for a new connection.
enum BatchAnswerScope {
  @TaskLocal static var active = false
}

@MainActor @Observable
public final class OverviewAnswerBatch: Identifiable {
  public enum State { case current, gone, skipped, disconnected, readFailed, sendFailed }
  public enum Problem { case changed, connection, read, send }

  // Check the original text before any card trims whitespace or shortens a preview.
  private nonisolated static func fitsOverviewLine(_ tool: ToolEntry) -> Bool {
    func hasControl(_ text: String) -> Bool {
      text.unicodeScalars.contains {
        $0.value < 0x20 || (0x7F...0x9F).contains($0.value) || $0.value == 0x2028 || $0.value == 0x2029
      }
    }
    guard !tool.locations.contains(where: { hasControl($0.path) }) else { return false }
    if let raw = tool.rawInput, hasControl(raw) {
      // Claude indents the input object. Decode just its one string to reject any additional fields.
      let prefix = "{\n  \"file_path\": "
      guard tool.toolKind == .read, tool.locations.count == 1, raw.hasPrefix(prefix), raw.hasSuffix("\n}"),
        let path = try? JSONDecoder().decode(String.self, from: Data(raw.dropFirst(prefix.count).dropLast(2).utf8)),
        path.utf8.elementsEqual(tool.locations[0].path.utf8)
      else { return false }
    }
    let subject = AskedSubject(tool)
    guard !subject.isIncomplete, let line = subject.text ?? (subject.kind == .input ? tool.title : nil),
      !hasControl(line), !line.allSatisfy(\.isWhitespace), !line.contains(String(repeating: " ", count: 16)),
      VisibleText.marked(line) == line
    else { return false }
    var columns = 0
    for scalar in line.unicodeScalars {
      let c = scalar.value
      if scalar.properties.generalCategory == .format { return false }
      columns += (0x20...0x7E).contains(c) || (0xA0...0x24F).contains(c) ? 1 : 2
      if columns > 60 { return false }
    }
    return subject.kind != .command || !["&&", "||", ";", "|"].contains { line.contains($0) }
  }

  /// Overview accepts only unambiguous one-time decisions. Codex also offers cancel-and-stop.
  public nonisolated static func choices(
    _ tool: ToolEntry, hostId: String, filter: String?, excludedSource: Bool
  ) -> (allow: String, deny: String)? {
    guard !excludedSource, filter == nil || hostId == filter, !tool.id.allSatisfy(\.isWhitespace),
      let permission = tool.permission, !permission.requestId.allSatisfy(\.isWhitespace),
      tool.toolKind != .search || tool.rawInput?.allSatisfy(\.isWhitespace) == false,
      tool.question == nil, permission.questions == nil, tool.elicitation == nil, tool.planVersion == nil,
      tool.content.isEmpty, tool.description?.isEmpty != false, tool.label?.isEmpty != false,
      tool.commandInput == nil, permission.commandPreview == nil, permission.reason?.isEmpty != false,
      permission.risky != true, permission.plan == nil, permission.elicitation == nil,
      tool.effectivePermissionRisk == .safe, tool.allowsQuickApproval, !tool.asksForAccess, fitsOverviewLine(tool),
      Set(permission.options.map(\.id)).count == permission.options.count
    else { return nil }
    let grants = permission.options.filter { $0.kind == .allowOnce }
    let refusals = permission.options.filter { $0.kind == .rejectOnce && $0.note != true }
    let continuing = refusals.filter { $0.id != "cancel" }
    guard grants.count == 1, let grant = grants.first, grant.note != true,
      let denial = refusals.first(where: { $0.id == "decline" })
        ?? (continuing.count == 1 ? continuing.first : refusals.count == 1 ? refusals.first : nil)
    else { return nil }
    for id in [grant.id, denial.id] {
      if id.allSatisfy(\.isWhitespace) || id == kettuAllowSessionOptionId || id == kettuAllowBotMcpOptionId { return nil }
    }
    return (grant.id, denial.id)
  }

  public struct Row {
    public let hostId: String
    public let computer: String
    public let sessionId: String
    public let title: String
    public let folder: String?
    public let tool: ToolEntry
    let excludedSource: Bool
    let filter: String?
    let client: HostClient
    let check: @MainActor () -> State
    let refresh: @MainActor () -> Void

    public init(
      hostId: String, computer: String, sessionId: String, title: String, folder: String?, tool: ToolEntry,
      excludedSource: Bool = false, filter: String? = nil, client: HostClient,
      check: @escaping @MainActor () -> State, refresh: @escaping @MainActor () -> Void
    ) {
      self.hostId = hostId
      self.computer = computer
      self.sessionId = sessionId
      self.title = title
      self.folder = folder
      self.tool = tool
      self.excludedSource = excludedSource
      self.filter = filter
      self.client = client
      self.check = check
      self.refresh = refresh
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
  public private(set) var problems: [Int: Problem] = [:]
  public private(set) var finished: Set<Int> = []
  private var closed = false

  public func invalidate() {
    closed = true
    selected.removeAll()
    pending = nil
  }

  private init(_ rows: [Row]) { self.rows = rows }

  /// A page owns the exact requests shown when the menu opened. No live list can replace a row.
  public static func open(_ candidates: [Row]) -> OverviewAnswerBatch? {
    let rows = candidates.filter {
      choices($0.tool, hostId: $0.hostId, filter: $0.filter, excludedSource: $0.excludedSource) != nil
    }
    return rows.count >= 2 ? OverviewAnswerBatch(rows) : nil
  }

  public func toggle(_ index: Int) {
    guard !closed, !busy, pending == nil, !finished.contains(index), rows.indices.contains(index) else { return }
    if !selected.insert(index).inserted { selected.remove(index) }
  }

  public func ask(allow: Bool) {
    guard !closed, !busy, pending == nil, !selected.isEmpty else { return }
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
      guard !closed else { return }
      let row = rows[index]
      let outcome = await submit(row, allow: allow, inFlight: inFlight)
      problems[index] = nil
      switch outcome {
      case .current: summary.sent += 1
      case .gone: summary.gone += 1
      case .skipped, .disconnected:
        summary.skipped += 1
        problems[index] = outcome == .skipped ? .changed : .connection
      case .readFailed, .sendFailed:
        summary.failed += 1
        problems[index] = outcome == .readFailed ? .read : .send
        continue
      }
      selected.remove(index)
      finished.insert(index)
    }
    result = summary
  }

  private func submit(_ row: Row, allow: Bool, inFlight: InFlightAnswers) async -> State {
    guard let requestId = row.tool.permission?.requestId,
      let finish = inFlight.begin(host: row.hostId, session: row.sessionId, target: .request(requestId))
    else { return .skipped }
    defer {
      finish()
      row.refresh()
    }
    return await BatchAnswerScope.$active.withValue(true) {
      let before = row.check()
      guard before == .current else { return before }
      var writing = false
      do {
        let latest = try await row.client.requests(row.sessionId)
        guard !closed else { return .skipped }
        let after = row.check()
        guard after == .current else { return after }
        let entries = latest.entries.map { ThreadEntry(json: $0) }.filter { $0.id == row.tool.id }
        guard !entries.isEmpty else { return .gone }
        guard entries.count == 1, case .tool(let tool) = entries[0], tool == row.tool,
          let choices = Self.choices(tool, hostId: row.hostId, filter: row.filter, excludedSource: row.excludedSource)
        else { return .skipped }
        writing = true
        try await row.client.respondToPermission(
          row.sessionId, requestId: requestId, optionId: allow ? choices.allow : choices.deny)
        return .current
      } catch let error as HostRequestError where error.code == "not_found" {
        return .gone
      } catch {
        return writing ? .sendFailed : .readFailed
      }
    }
  }
}
