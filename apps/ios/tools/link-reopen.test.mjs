// node --test tools/link-reopen.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('a new tap on the same approved page needs no computer or new answer', () => {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const cards = read('YuyuCode/Session/ElicitationCards.swift')
  const answers = read('YuyuCode/Requests/RequestAnswerer.swift')
  const wait = read('Packages/YuyuKit/Sources/YuyuKit/LinkAnswerWait.swift')
  const retry = cards.match(/^ {2}private func retry\(\) \{[\s\S]*?^ {2}}/m)
  const row = cards.match(
    /if let link, !link\.opened \|\| finishing \{\s+ApprovedElicitationLink\((.*)\)/,
  )
  const approval = answers.match(/^final class ElicitationLinkApproval \{[\s\S]*?^}/m)
  const sent = answers.match(
    /^ {12}if open \{ link\.askedToOpen = true }[\s\S]*?^ {12}link.route = route/m,
  )
  assert.ok(retry && row && approval && sent)

  // Exercise the real tap, approval record and timeout, with an offline computer. Each call
  // to answerLink would start another round trip instead of reopening the confirmed page.
  const input = `
${wait}
enum Kind { case allow, deny; var allows: Bool { self == .allow } }
enum Ask { case url(server: String, message: String, url: String) }
enum Result { case answered(String, Kind, String?), withdrawn }
struct Option { var id = "yes"; var kind = Kind.allow }
struct Permission {
  var options = [Option()]
  var elicitation: Ask? = .url(server: "service", message: "Review", url: "https://example.org/start")
}
struct Page { var kind = "url"; var server = "service"; var url: String? = "https://example.org/start" }
public struct ToolEntry {
  var id = "entry"
  var permission: Permission?
  var elicitation: Page? = Page()
  var permissionResult: Result? = .answered("yes", .allow, nil)
}
enum ThreadEntry { case tool(ToolEntry) }
struct ThreadState { var byId: [String: ThreadEntry] = [:] }
final class BotWorkLinkApproval {}
final class HostModel {
  let id = "host"
  var welcomeGeneration = 1
  var app: App? = App()
}
final class App {
  var lock: App { self }
  var account: App { self }
  var signedInId: App { self }
  var value: String? = "owner"
  var locked = false
  weak var paired: HostModel?
  func pairedBotHomeHost(_ id: String) -> HostModel? { paired }
}
final class SessionModel {
  let host = HostModel()
  let id = "session"
  var thread: ThreadState? = ThreadState()
  var calls = 0, opens = 0
  var answerer: SessionModel { self }
  func answerLink(_ link: ElicitationLinkApproval, open: Bool, workHost: HostModel, openPage: () -> Void) {
    calls += 1
  }
}
enum ElicitationSite { static func web(_ text: String) -> URL? { URL(string: text) } }
${approval[0]}
extension ElicitationLinkApproval {
  func open(using: Bool, model: SessionModel?) { model?.opens += 1 }
}
struct Row {
  let link: ElicitationLinkApproval
  let model: SessionModel
  var answered: ToolEntry?
  var envAnswerer: SessionModel?
  let openURL = true
  ${retry[0].replace('private func', 'func')}
}
for scenario in ["approved", "reconnected", "late", "uncertain", "locked", "account", "unpaired", "server", "url", "declined"] {
  let model = SessionModel()
  let workHost = model.host, target = workHost
  let accountId = workHost.app?.account.signedInId.value
  let route: BotWorkLinkApproval? = nil
  let session = model.id, open = true
  workHost.app?.paired = workHost
  let request = ToolEntry(permission: Permission(), permissionResult: nil)
  let link = ElicitationLinkApproval(tool: request, page: URL(string: "https://example.org/start"))
  ${sent[0]}
  guard let tap = link.wait.begin(connected: { true }, expired: {}) else { fatalError() }
  if scenario == "late" { link.wait.startDeadline(tap, timeout: .zero) }
  if link.wait.finish(tap, allowed: scenario != "uncertain") && scenario == "late" { print("unexpected open") }
  let tool = ToolEntry()
  var current = tool
  switch scenario {
  case "reconnected": workHost.welcomeGeneration += 1
  case "locked": workHost.app?.locked = true
  case "account": workHost.app?.value = "other"
  case "unpaired": workHost.app?.paired = nil
  case "server": current.elicitation?.server = "changed"
  case "url": current.elicitation?.url = "https://example.org/changed"
  case "declined": current.permissionResult = .answered("no", .deny, nil)
  default: break
  }
  model.thread?.byId[tool.id] = .tool(current)
  Row(${row[1]}).retry()
  print(scenario, model.opens, model.calls)
}
`
  const result = spawnSync(
    'swift',
    ['-swift-version', '6', '-default-isolation', 'MainActor', '-'],
    { input, encoding: 'utf8', timeout: 60_000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'approved 1 0',
    'reconnected 1 0',
    'late 1 0',
    'uncertain 0 1',
    'locked 0 0',
    'account 0 0',
    'unpaired 0 0',
    'server 0 0',
    'url 0 0',
    'declined 0 0',
  ])
})
