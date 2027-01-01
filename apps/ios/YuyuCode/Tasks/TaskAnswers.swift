import SwiftUI
import YuyuKit

/// The page changed while the computer was checking a retry.
struct StaleTaskAnswer: Error {}

/// What became of an answer to a step that waits.
enum StepSend {
  case sent(TaskView)
  /// One for the same step is on its way already.
  case ignored
  /// The step no longer waits: it was answered elsewhere, or the task moved on or ended.
  case handled(TaskView)
  case failed(String?)
}

extension HostModel {
  /// A step that waits, as every page that answers it names it in `taskDrafts` and `taskSends`.
  func stepKey(_ taskId: String, _ need: TaskNeed) -> String { "\(taskId)/\(TaskDockWords.key(need))" }

  /// The note written for a step that waits, kept until it is sent or put away.
  func stepDraft(_ key: String) -> Binding<String> {
    Binding(get: { self.taskDrafts[key] ?? "" }, set: { self.taskDrafts[key] = $0.isEmpty ? nil : $0 })
  }

  /// Sends one answer for a step that waits. A second one while it is on its way is dropped, the
  /// note stays until the answer went, and a refusal reads the task again to tell a step already
  /// handled from a request that failed. Only a missing task on tasks.get gives onRefresh nil.
  func send(
    _ taskId: String, _ key: String, expected: TaskView? = nil,
    onRefresh: (TaskView?) -> Void = { _ in }, _ request: (HostClient) async throws -> TaskView
  ) async -> StepSend {
    guard taskSends.insert(key).inserted else { return .ignored }
    defer { taskSends.remove(key) }
    let draft = taskDrafts[key]
    let generation = welcomeGeneration
    var checked = false
    do {
      // A reconnect or Face ID can leave a cached dock pointing at a round that no longer waits.
      let current = try await client.task(taskId)
      guard !Task.isCancelled, generation == welcomeGeneration, state.isConnected, let app, app.host(id) === self,
        !app.lock.locked, !app.lock.unlocking, current.id == taskId
      else { return .ignored }
      let matches = TaskDock.needs(current).filter { stepKey(taskId, $0) == key }
      guard matches.count == 1, let need = matches.first else { return .handled(current) }
      if let expected {
        guard expected.needs.contains(need), current.workflow == expected.workflow else { return .handled(current) }
        switch need {
        case .review(_, let round), .person(_, let round), .stuck(_, let round, _, _):
          guard let shown = expected.rounds.first(where: { $0.id == round }),
            current.rounds.first(where: { $0.id == round }) == shown
          else { return .handled(current) }
        case .blocked, .endMerge:
          guard current.matchesRetry(expected, need) else { return .handled(current) }
        default: break
        }
      }
      checked = true
      let view = try await request(client)
      if taskDrafts[key] == draft { taskDrafts[key] = nil }
      return .sent(view)
    } catch {
      guard !Task.isCancelled, generation == welcomeGeneration, !wasRemoved else { return .ignored }
      let stale = error is StaleTaskAnswer
      if !stale {
        let refusal = error as? HostRequestError
        guard checked else {
          if let refusal, refusal.code == "not_found", refusal.reply == nil { onRefresh(nil) }
          return .failed(words(for: error))
        }
        // The computer may have taken an answer whose reply got lost, so only one that never left skips the read.
        if refusal?.unsentLocally == true { return .failed(words(for: error)) }
      }
      guard state.isConnected else { return stale ? .ignored : .failed(words(for: error)) }
      do {
        let now = try await client.task(taskId)
        guard !Task.isCancelled, generation == welcomeGeneration, !wasRemoved, now.id == taskId else { return .ignored }
        if stale || !TaskDock.needs(now).contains(where: { stepKey(taskId, $0) == key }) { return .handled(now) }
        onRefresh(now)
      } catch let read as HostRequestError where read.code == "not_found" {
        guard !Task.isCancelled, generation == welcomeGeneration, !wasRemoved else { return .ignored }
        onRefresh(nil)
        if stale { return .failed(words(for: read)) }
      } catch {
        guard !Task.isCancelled, generation == welcomeGeneration, !wasRemoved else { return .ignored }
        if stale { return .failed(words(for: error)) }
      }
      return .failed(words(for: error))
    }
  }

  static var stepHandled: String {
    String(localized: "This step was already handled. The task has moved on.")
  }
}

/// Notes written for steps of this task that no longer wait, so an answer given elsewhere does not
/// throw away what was typed here.
struct TaskLeftNotes: View {
  let view: TaskView
  let host: HostModel

  private var keys: [String] {
    let waiting = Set(TaskDock.needs(view).map { host.stepKey(view.id, $0) })
    return host.taskDrafts.keys.filter {
      $0.hasPrefix("\(view.id)/") && !waiting.contains($0) && !host.taskSends.contains($0)
    }.sorted()
  }

  var body: some View {
    ForEach(keys, id: \.self) { key in
      Banner(tone: .bad, icon: .alert) {
        VStack(alignment: .leading, spacing: 6) {
          Text("This step no longer waits. Your note is still here:")
          Text(verbatim: host.taskDrafts[key] ?? "").textSelection(.enabled).lineLimit(6)
          Button("Discard note") { host.taskDrafts[key] = nil }.fontWeight(.medium)
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 8)
    }
  }
}

/// The files and links a round handed in, beside its document and note.
struct TaskHandedFiles: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL
  @State private var openedFile: WorkflowOutput.File?
  let round: RoundView
  let host: HostModel

  var body: some View {
    let files = round.handedFiles
    if !files.isEmpty {
      WorkflowOutputRows(outputs: WorkflowOutput.list(files, branch: nil, on: host)) { target in
        switch target {
        case .document(let id, _): app.open(.artifact(hostId: host.id, id: id, sheet: nil))
        case .link(let url): openURL(url)
        case .file(let file): openedFile = file
        }
      }
      .sheet(item: $openedFile) { DeliveredFileSheet(host: host, path: $0.id) }
      .task(id: files) {
        for case .pullRequest(let url) in files {
          if let reference = URL(string: url).flatMap(GitHubReference.init(link:)) { host.references.read(reference) }
        }
      }
    }
  }
}
