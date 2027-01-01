import Foundation
import Testing
import YuyuKit

@main struct TaskStepRunner {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

private func reviewTask(_ id: String, updatedAt: Int = 3_000) throws -> JSONValue {
  var view = try #require(taskView().objectValue)
  guard case .array(var rounds)? = view["rounds"], var round = rounds[1].objectValue else {
    throw CancellationError()
  }
  round["id"] = .string(id)
  round["state"] = "reviewing"
  rounds[1] = .object(round)
  view["rounds"] = .array(rounds)
  view["needs"] = [["kind": "review", "stepId": "build", "roundId": .string(id)]]
  view["updatedAt"] = .int(updatedAt)
  return .object(view)
}

actor Computer: HostChannel {
  private var reads: [Result<JSONValue, HostRequestError>]
  private let failure: HostRequestError
  private let onRead: (@Sendable (Int) async -> Void)?
  private(set) var reviews: [String] = []
  private(set) var gets = 0

  init(
    _ reads: [Result<JSONValue, HostRequestError>], failure: HostRequestError,
    onRead: (@Sendable (Int) async -> Void)? = nil
  ) {
    self.reads = reads
    self.failure = failure
    self.onRead = onRead
  }

  init(_ reads: [Result<JSONValue, HostRequestError>], rejection: String) {
    self.reads = reads
    self.failure = HostRequestError(code: rejection, message: "Computer refused")
    self.onRead = nil
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    if method == "tasks.get" {
      gets += 1
      if let onRead { await onRead(gets) }
      guard !reads.isEmpty else { throw CancellationError() }
      return try reads.removeFirst().get()
    }
    #expect(method == "tasks.review")
    reviews.append(try #require(params["roundId"]?.stringValue))
    throw failure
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
  let locked = false, unlocking = false
  var wasRemoved = false
  var isConnected = true
  var welcomeGeneration = 1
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

  @Test(arguments: [
    "local", "preflight", "refused", "waiting", "offline", "timeout", "lostWaiting", "unreadable",
    "removed", "gone", "deleted",
  ])
  func oldApprovalNeverAnswersTheNewRound(_ path: String) async throws {
    let old = try reviewTask("r2"), refreshed = try reviewTask("r2", updatedAt: 4_000), new = try reviewTask("r3")
    let missing = HostRequestError(code: "not_found", message: "Task deleted")
    let gone = ["removed", "gone", "deleted"].contains(path)
    let local = path == "local" || path == "deleted"
    let before = local || path == "preflight" || path == "gone"
    let unsent = path == "offline"
    let stillWaiting = path == "waiting" || path == "lostWaiting"
    let failure: HostRequestError =
      switch path {
      case "offline": HostRequestError(code: "offline", message: "Computer refused", unsentLocally: true)
      case "timeout", "lostWaiting": HostRequestError(code: "timeout", message: "Computer refused")
      case "unreadable":
        HostRequestError(
          code: "internal", message: "Computer refused", reply: ReplyFailure(stage: .decode, code: "bad_json"))
      default: HostRequestError(code: "conflict", message: "Computer refused")
      }
    let latest: Result<JSONValue, HostRequestError> =
      if gone {
        .failure(missing)
      } else if path == "lostWaiting" {
        .success(refreshed)
      } else if path == "waiting" {
        .success(old)
      } else {
        .success(new)
      }
    let computer = Computer(before ? [latest] : [.success(old), latest], failure: failure)
    let host = HostModel(computer)
    let shown = try (local ? new : old).decode(as: TaskView.self)
    host.workflowSnapshots[shown.id] = shown
    let model = TaskPageModel(host: host, taskId: shown.id)
    let sent = await model.review("r2", approve: true, note: nil)
    let writes = await computer.reviews
    let reads = await computer.gets
    #expect(!sent && writes == (before ? [] : ["r2"]))
    #expect(reads == (before || unsent ? 1 : 2))
    #expect(host.taskSends.isEmpty)
    if gone {
      #expect(model.removed && model.view == nil && model.actionError == nil)
      #expect(host.workflowSnapshots[shown.id] == nil)
    } else if unsent {
      #expect(model.actionError == "Computer refused" && model.view == shown)
    } else if stillWaiting {
      let expected = try (path == "lostWaiting" ? refreshed : old).decode(as: TaskView.self)
      #expect(model.actionError == "Computer refused" && model.view == expected)
    } else {
      #expect(model.actionError == "This step has changed")
      #expect(model.view?.actionableNeeds() == [.review(stepId: "build", roundId: "r3")])
    }
  }

  @Test func disconnectedStaleAnswerIsIgnoredWithoutError() async throws {
    let old = try reviewTask("r2")
    let computer = Computer([.success(old)], rejection: "conflict")
    let host = HostModel(computer)
    let shown = try old.decode(as: TaskView.self)
    let need = try #require(TaskDock.needs(shown).first)
    let result = await host.send(shown.id, host.stepKey(shown.id, need), expected: shown) { _ in
      host.isConnected = false
      throw StaleTaskAnswer()
    }
    let reads = await computer.gets
    let writes = await computer.reviews
    #expect(reads == 1 && writes.isEmpty && host.taskSends.isEmpty)
    if case .ignored = result {
    } else {
      Issue.record("Expected stale answer while disconnected to be ignored")
    }
  }

  @Test(arguments: ["not_found", "timeout"])
  func refreshFailureAfterReconnectOrRemovalIsIgnored(_ code: String) async throws {
    let old = try reviewTask("r2")
    let shown = try old.decode(as: TaskView.self)
    let need = try #require(TaskDock.needs(shown).first)
    let readError = HostRequestError(code: code, message: "Read failed")
    final class Holder { var host: HostModel? }
    let holder = Holder()
    let computer = Computer(
      [.success(old), .failure(readError)],
      failure: HostRequestError(code: "conflict", message: "Computer refused"),
      onRead: { count in
        if count == 2 {
          await MainActor.run { holder.host?.welcomeGeneration += 1 }
        }
      })
    let host = HostModel(computer)
    holder.host = host
    var refreshed = false
    let result = await host.send(
      shown.id, host.stepKey(shown.id, need), expected: shown,
      onRefresh: { _ in refreshed = true }
    ) { client in
      try await client.reviewRound(taskId: shown.id, roundId: "r2", approve: true, note: nil)
    }
    #expect(!refreshed && host.taskSends.isEmpty)
    if case .ignored = result {
    } else {
      Issue.record("Expected refresh failure after reconnect to be ignored")
    }
  }
}
