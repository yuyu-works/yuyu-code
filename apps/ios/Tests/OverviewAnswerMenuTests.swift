import Foundation
import Testing
import YuyuKit

@main struct OverviewMenuTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

actor Computer: HostChannel {
  let entry: JSONValue
  var writes: [JSONValue] = []

  init(_ id: String, mustAsk: Bool) {
    entry = [
      "id": "entry", "kind": "tool", "title": "Read", "toolKind": "read",
      "rawInput": "{\n  \"file_path\": \"notes.txt\"\n}",
      "locations": [["path": "notes.txt", "line": 1]], "content": [], "status": "pending",
      "permission": [
        "requestId": .string("r" + id), "mustAsk": .bool(mustAsk),
        "options": [
          ["kind": "reject_once", "id": .string("no" + id), "name": "Deny"],
          ["kind": "allow_once", "id": .string("yes" + id), "name": "Allow once"],
        ],
      ],
    ]
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "sessions.requests" { return ["entries": .array([entry])] }
    #expect(method == "permissions.respond")
    writes.append(params)
    return .null
  }
}

final class HostModel {
  let id: String
  let computer: Computer
  let client: HostClient
  var tool: ToolEntry
  var summaries: [String: NeedItem.Summary] = [:]
  func summary(_ id: String) -> NeedItem.Summary? { summaries[id] }
  var displayName: String { id }
  var state: HostModel { self }
  let isConnected = true
  let wasRemoved = false
  let welcomeGeneration = 1
  func requestsMayDiffer(_ session: String) {}

  init(_ id: String, mustAsk: Bool = false) throws {
    self.id = id
    let host = Computer(id, mustAsk: mustAsk)
    computer = host
    client = HostClient(channel: host)
    guard case .tool(let read) = ThreadEntry(json: try #require(host.entry.objectValue)) else {
      throw CancellationError()
    }
    tool = read
  }
}

struct NeedItem {
  struct Summary {
    var parentId: String?
    var isBotMain = false
    var isBotWork = false
    var bot: String?
    var origin: SessionOrigin = .user
  }
  struct Run { let botId: String? }
  enum Kind { case session(Summary), run(Run), task }
  let host: HostModel
  var kind: Kind = .session(Summary())
  var id: String { host.id + "/s/entry" }
  let sessionId: String? = "s"
  let entryId: String? = "entry"
  let title = "Read"
  let folder: String? = nil
  func ask(_ asks: PendingAsks) -> Ask? { asks.ask(host, "s", entryId: "entry") }
}

enum Ask: Equatable { case permission(ToolEntry) }

final class PendingAsks {
  var forwarded: Set<String> = []
  func ask(_ host: HostModel, _ session: String, entryId: String) -> Ask? { .permission(host.tool) }
  func isBotWork(_ host: HostModel, _ session: String, entryId: String) -> Bool { forwarded.contains(host.id) }
}

final class AppModel {
  var hostFilter: String?
  var requests: AppModel { self }
  let asks = PendingAsks()
  let inFlight = InFlightAnswers()
  var lock: AppModel { self }
  var locked = false
  var items: [NeedItem] = []
  func standing(in app: AppModel) -> [NeedItem] { items }
  func host(_ id: String) -> HostModel? { items.first { $0.host.id == id }?.host }
}

enum AppLock { static func mayAllow() async -> Bool { true } }
enum Palette { static let ink = 0 }

// Stand-ins for SwiftUI controls invoke only the selected action in the actual toolbar menu.
final class MenuHarness {
  let app = AppModel()
  var batch: OverviewAnswerBatch?
  var confirming = false
  func select() {}
  func Menu(content: () -> Void, label: () -> Void) { content() }
  func TitlePill(_ text: String, menu: Bool, tint: Int) {}
  func Text(_ text: String, tableName: String? = nil) -> String { text }
  func Button(_ text: String, action: () -> Void) {}
  func Button(action: () -> Void, label: () -> String) {
    if label() == "Answer together…" { action() }
  }
}

@Test(arguments: [false, true])
func overviewMenuToConfirmedWrites(allow: Bool) async throws {
  let ui = MenuHarness()
  let a = try HostModel("A"), b = try HostModel("B"), c = try HostModel("C", mustAsk: true)
  ui.app.items = [NeedItem(host: a), NeedItem(host: b), NeedItem(host: c)]
  ui.app.hostFilter = a.id
  ui.selectFromMenu()
  #expect(ui.batch == nil)
  ui.app.hostFilter = nil
  a.summaries["parent"] = .init()
  for origin in [NeedItem.Kind.session(.init(parentId: "parent")), .session(.init(isBotMain: true)),
                 .session(.init(isBotWork: true)),
                 .session(.init(origin: .routine)), .run(.init(botId: nil)), .run(.init(botId: "bot"))] {
    ui.app.items[1].kind = origin
    ui.selectFromMenu()
    #expect(ui.batch == nil)
  }
  ui.app.items[1] = NeedItem(host: b)
  ui.app.asks.forwarded.insert(b.id)
  ui.selectFromMenu()
  #expect(ui.batch == nil)
  ui.app.asks.forwarded.removeAll()
  let plain = b.tool
  b.tool.question = "Pick one"
  b.tool.permission?.options = [
    .init(id: "choice-0", name: "A", kind: .allowOnce), .init(id: "choice-1", name: "B", kind: .allowOnce),
  ]
  ui.selectFromMenu()
  #expect(ui.batch == nil)
  b.tool = plain
  b.tool.question = "Confirm\nPublish?"
  ui.selectFromMenu()
  #expect(ui.batch == nil)
  b.tool = plain
  b.tool.locations = []
  b.tool.rawInput = String(repeating: "x", count: 61)
  ui.selectFromMenu()
  #expect(ui.batch == nil)
  b.tool.toolKind = .search
  b.tool.title = "Search for 'token' in src"
  b.tool.rawInput = nil
  ui.selectFromMenu()
  #expect(ui.batch == nil)
  b.tool = plain
  ui.selectFromMenu()
  let batch = try #require(ui.batch)
  #expect(batch.rows.map(\.hostId) == ["A", "B"])
  ui.tapRow(0)
  ui.tapRow(1)
  ui.choose(allow: allow)
  #expect(ui.confirming && batch.selected.count == 2)
  #expect(await a.computer.writes.isEmpty)
  #expect(await b.computer.writes.isEmpty)
  await ui.confirm()
  for host in [a, b] {
    let expected: JSONValue = ["sessionId": "s", "requestId": .string("r" + host.id),
                               "optionId": .string((allow ? "yes" : "no") + host.id)]
    #expect(await host.computer.writes == [expected])
  }
  #expect(await c.computer.writes.isEmpty)
}

@Test(arguments: [false, true])
func routineOrMissingParentBeforeConfirmationIsSkipped(removeParent: Bool) async throws {
  let ui = MenuHarness()
  let a = try HostModel("A"), b = try HostModel("B")
  b.summaries["parent"] = .init()
  ui.app.items = [NeedItem(host: a), NeedItem(host: b, kind: .session(.init(parentId: "parent")))]
  ui.selectFromMenu()
  let batch = try #require(ui.batch)
  ui.tapRow(0)
  ui.tapRow(1)
  ui.choose(allow: true)
  if removeParent {
    b.summaries.removeAll()
  } else {
    ui.app.items[1].kind = .run(.init(botId: nil))
  }
  await ui.confirm()
  #expect(batch.result?.sent == 1 && batch.result?.skipped == 1)
  #expect(await a.computer.writes.count == 1)
  #expect(await b.computer.writes.isEmpty)
}
