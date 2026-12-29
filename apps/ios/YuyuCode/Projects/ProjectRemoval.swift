import SwiftUI
import YuyuKit

/// What removing a project from Kettu costs, said before it goes: its sessions leave Kettu, the
/// running ones stop, and the folder stays on the computer.
enum ProjectRemoval {
  /// Its sessions in Kettu: every top-level one, archived or not.
  static func sessions(_ host: HostModel, _ path: String) -> [SessionSummary] {
    host.summaries.values.filter { $0.projectPath == path && $0.parentId == nil && !$0.scratch }
  }

  /// What removing stops, when the host can say.
  static func stopping(_ host: HostModel, _ path: String) async -> [RunningWork] {
    let running = sessions(host, path).filter { $0.status.isRunning }.map(\.id)
    return running.isEmpty ? [] : ((try? await host.client.runningWork(running)) ?? [])
  }

  /// The sessions that leave Kettu, the running ones that stop, and that the folder stays.
  static func message(_ host: HostModel, _ path: String, stopping: [RunningWork]) -> String {
    let sessions = sessions(host, path)
    let count = sessions.count
    let running = sessions.filter { $0.status.isRunning }
    var parts: [String] = []
    if count > 0 { parts.append(String(localized: "Its \(count) sessions leave Kettu.")) }
    let named = stopping.compactMap { work in work.title ?? host.summaries[work.sessionId]?.title }
    if !named.isEmpty {
      let list = named.prefix(3).formatted(.list(type: .and))
      parts.append(
        named.count == 1
          ? String(localized: "\(list) is running and stops.") : String(localized: "\(list) are running and stop."))
    } else if !running.isEmpty {
      parts.append(String(localized: "\(running.count) running sessions stop."))
    }
    let stay = String(localized: "The folder and its files stay on \(host.displayName).")
    return parts.isEmpty ? stay : parts.joined(separator: " ") + "\n\n" + stay
  }
}

extension View {
  /// Once `asking` turns on, names what removing `project` stops and asks before `remove` runs
  /// with the exact project that was confirmed.
  func removeProjectConfirmation(
    _ asking: Binding<Bool>, host: HostModel, project: Project?, remove: @escaping (Project) -> Void
  ) -> some View {
    modifier(RemoveProjectConfirmation(asking: asking, host: host, project: project, remove: remove))
  }

  /// Backwards-compatible overload for callers whose `project` does not change in place.
  func removeProjectConfirmation(
    _ asking: Binding<Bool>, host: HostModel, project: Project?, remove: @escaping () -> Void
  ) -> some View {
    modifier(RemoveProjectConfirmation(asking: asking, host: host, project: project, remove: { _ in remove() }))
  }
}

private struct RemoveProjectConfirmation: ViewModifier {
  private struct PendingRemoval {
    let project: Project
    let message: String
  }

  @Binding var asking: Bool
  let host: HostModel
  let project: Project?
  let remove: (Project) -> Void
  /// Pending confirmation bound to the exact project captured when removal was requested.
  @State private var pending: PendingRemoval?
  /// In-flight `runningWork` lookup task, cancelled immediately if the project changes or disappears.
  @State private var loadTask: Task<Void, Never>?
  /// Monotonic token guarding against stale `runningWork` completions after switches or cancellations.
  @State private var requestToken = 0

  private var shown: Binding<Bool> {
    Binding(
      get: { pending != nil },
      set: { if !$0 { pending = nil } }
    )
  }

  func body(content: Content) -> some View {
    content
      .onChange(of: asking) { _, now in
        guard now else {
          cancelPendingCheck()
          return
        }
        guard let target = project else {
          asking = false
          return
        }
        cancelPendingCheck()
        pending = nil
        let token = requestToken
        let targetHostId = host.id
        let targetPath = target.path
        loadTask = Task { @MainActor in
          let stopping = await ProjectRemoval.stopping(host, targetPath)
          guard !Task.isCancelled, requestToken == token, host.id == targetHostId, project?.path == targetPath else {
            return
          }
          let text = ProjectRemoval.message(host, targetPath, stopping: stopping)
          loadTask = nil
          asking = false
          pending = PendingRemoval(project: target, message: text)
        }
      }
      // yuyu: The task captures its original host, so observe a replacement on the live view.
      .onChange(of: host.id) { _, _ in dismissConfirmation() }
      .onChange(of: project?.path) { _, _ in dismissConfirmation() }
      .onDisappear { dismissConfirmation() }
      .alert(
        Text("Remove \(pending?.project.name ?? "")?"),
        isPresented: shown,
        presenting: pending
      ) { confirmed in
        Button("Cancel", role: .cancel) {}
        Button("Remove", role: .destructive) { remove(confirmed.project) }
      } message: { confirmed in
        Text(verbatim: confirmed.message)
      }
  }

  private func dismissConfirmation() {
    cancelPendingCheck()
    pending = nil
    if asking { asking = false }
  }

  private func cancelPendingCheck() {
    requestToken &+= 1
    loadTask?.cancel()
    loadTask = nil
  }
}
