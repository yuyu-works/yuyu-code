import Foundation
import Testing
import YuyuKit

@main struct TaskStepRunner {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

private func reviewTask(_ id: String) throws -> JSONValue {
  var view = try #require(taskView().objectValue)
  guard case .array(var rounds)? = view["rounds"], var round = rounds[1].objectValue else {
    throw CancellationError()
  }
  round["id"] = .string(id)
  round["state"] = "reviewing"
  rounds[1] = .object(round)
  view["rounds"] = .array(rounds)
  view["needs"] = [["kind": "review", "stepId": "build", "roundId": .string(id)]]
  return .object(view)
}

actor Computer: HostChannel {
  private var reads: [Result<JSONValue, HostRequestError>]
  private let rejection: String
  private(set) var reviews: [String] = []
  private(set) var gets = 0

  init(_ reads: [Result<JSONValue, HostRequestError>], rejection: String) {
    self.reads = reads
    self.rejection = rejection
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "tasks.get" {
      gets += 1
      guard !reads.isEmpty else { throw CancellationError() }
      return try reads.removeFirst().get()
    }
    #expect(method == "tasks.review")
    reviews.append(try #require(params["roundId"]?.stringValue))
    throw HostRequestError(code: rejection, message: "Computer refused")
  }
}

enum AppLock { static func mayAllow() async -> Bool { true } }

final class HostModel {
  let client: HostClient
  let id = "computer"
  var state: HostModel { self }
  var info: HostModel { self }
  let version = "0.2.18"
  var app: HostModel? { self }
  var lock: HostModel { self }
  let locked = false, unlocking = false, wasRemoved = false, isConnected = true
  let welcomeGeneration = 1
  var tasks: [String: TaskSummary] = [:]
  var workflowSnapshots: [String: TaskView] = [:]
  var taskDrafts: [String: String] = [:]
  var taskSends: Set<String> = []
  init(_ channel: Computer) { client = HostClient(channel: channel) }
  func host(_ id: String) -> HostModel? { self }
  func words(for error: any Error) -> String? { (error as? HostRequestError)?.message }
  func loadTaskSessions(_ id: String) async {}
  func applyTaskSummary(_ summary: TaskSummary) { tasks[summary.id] = summary }
}

@Suite struct TaskStepTests {
  @Test(arguments: ["answer", "sendBack", "retry", "recover"])
  func staleCommandsRefreshWithoutWriting(_ action: String) async throws {
    let task = try reviewTask("r3")
    let computer = Computer([.success(task)], rejection: "conflict")
    let host = HostModel(computer)
    let shown = try task.decode(as: TaskView.self)
    host.workflowSnapshots[shown.id] = shown
    let model = TaskPageModel(host: host, taskId: shown.id)
    let need = TaskNeed.stuck(stepId: "build", roundId: "r2", reason: .sendBackLimit, detail: nil)
    let sent: Bool
    switch action {
    case "answer": sent = await model.answer("r2", outcome: "Built", note: nil)
    case "sendBack": sent = await model.review("r2", approve: false, note: nil)
    case "retry": sent = await model.retry("build", need: need, shown: shown, draft: "")
    default: sent = await model.recover(.allowSendBack, need, note: nil)
    }
    let reads = await computer.gets
    let writes = await computer.reviews
    #expect(!sent && reads == 1 && writes.isEmpty)
    #expect(model.actionError == "This step has changed")
  }

  @Test(arguments: ["local", "preflight", "refused", "waiting", "offline", "timeout", "removed", "gone", "deleted"])
  func oldApprovalNeverAnswersTheNewRound(_ path: String) async throws {
    let old = try reviewTask("r2"), new = try reviewTask("r3")
    let missing = HostRequestError(code: "not_found", message: "Task deleted")
    let gone = ["removed", "gone", "deleted"].contains(path)
    let local = path == "local" || path == "deleted"
    let before = local || path == "preflight" || path == "gone"
    let transport = path == "offline" || path == "timeout"
    let latest: Result<JSONValue, HostRequestError> = gone ? .failure(missing) : .success(path == "waiting" ? old : new)
    let computer = Computer(before ? [latest] : [.success(old), latest], rejection: transport ? path : "conflict")
    let host = HostModel(computer)
    let shown = try (local ? new : old).decode(as: TaskView.self)
    host.workflowSnapshots[shown.id] = shown
    let model = TaskPageModel(host: host, taskId: shown.id)
    let sent = await model.review("r2", approve: true, note: nil)
    let writes = await computer.reviews
    let reads = await computer.gets
    #expect(!sent && writes == (before ? [] : ["r2"]))
    #expect(reads == (before || transport ? 1 : 2))
    #expect(host.taskSends.isEmpty)
    if gone {
      #expect(model.removed && model.view == nil && model.actionError == nil)
      #expect(host.workflowSnapshots[shown.id] == nil)
    } else if path == "waiting" || transport {
      #expect(model.actionError == "Computer refused" && model.view == shown)
    } else {
      #expect(model.actionError == "This step has changed")
      #expect(model.view?.actionableNeeds() == [.review(stepId: "build", roundId: "r3")])
    }
  }
}
