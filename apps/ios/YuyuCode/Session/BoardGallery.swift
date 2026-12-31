#if DEBUG
  import SwiftUI
  import YuyuKit

  /// Launch with -KettuGallery board to inspect long command summaries in the real drawer.
  struct BoardGallery: View {
    @State private var host = makeHost()
    @State private var screen = UUID()
    @State private var shown = false

    var body: some View {
      let session = host.session("board")
      ZStack {
        Palette.app.ignoresSafeArea()
        Button("Board") { shown = true }
      }
      .drawer(isPresented: $shown) { BoardDrawer(session: session) }
      .task {
        host.start()
        while !host.loaded {
          if Task.isCancelled { return }
          try? await Task.sleep(for: .milliseconds(50))
        }
        await session.appear(screen)
        shown = true
      }
      .onDisappear { session.disappear(screen) }
    }

    private static func makeHost() -> HostModel {
      let now = Date.now.timeIntervalSince1970 * 1000
      let longDuration: Double = 83 * 60_000
      func command(
        _ id: String, _ title: String, _ status: String, _ ago: Double, _ summary: String? = nil,
        duration: Double = 32_000
      ) -> JSONValue {
        [
          "id": .string(id), "kind": "shell", "title": .string(title), "command": .string(title),
          "status": .string(status), "startedAt": .double(now - ago - duration),
          "endedAt": status == "running" ? nil : .double(now - ago), "summary": summary.map(JSONValue.string) ?? .null,
        ]
      }
      let check = "swift test --package-path Packages/Journal --filter SyncIntegrationTests"
      let tasks: [JSONValue] = [
        command(
          "live", "xcodebuild -scheme Journal -destination 'platform=iOS Simulator,name=iPhone 16 Pro Max' test",
          "running", 0, duration: longDuration),
        command(
          "exit", check, "failed", 60_000, "Background command \"\(check)\" failed with exit code 1",
          duration: longDuration),
        command(
          "reason", "make preview", "failed", 120_000,
          "The preview server could not start because the requested port was already in use by another application."),
        command(
          "archive", "tar -czf build/journal-preview.tar.gz --exclude node_modules Sources Resources Tests",
          "completed", 160_000),
        command("gemini", "npm test", "failed", 200_000, "Command exited with code 1."),
        command(
          "done", "swift build", "completed", 240_000, "Background command \"swift build\" completed (exit code 0)"),
        command("stop", "npm run watch", "stopped", 300_000),
      ]

      func session(_ id: String, _ title: String, child: Bool = false) -> JSONValue {
        [
          "id": .string(id), "title": .string(title), "agentId": "claude-code", "projectPath": "/Projects/Journal",
          "status": child ? "failed" : "ready", "attention": child ? "error" : "none", "permissionCount": 0,
          "origin": child ? "subagent" : "user", "parentId": child ? "board" : nil,
          "createdAt": .double(now - 600_000), "updatedAt": .double(now), "missing": false, "scratch": false,
          "config": [], "commands": [], "queue": [], "queuePaused": false, "background": child ? [] : .array(tasks),
        ]
      }
      let root = session("board", "Journal")
      let child = session(
        "review", "Review the offline synchronization logic for the journal and report any conflicts between devices",
        child: true)
      var answers = ComputersGallery.answers()
      answers["sessions.list"] = [root, child]
      answers["sessions.watch"] = .null
      answers["sessions.unwatch"] = .null
      answers["sessions.taskOutput"] = ["output": "SyncIntegrationTests: 1 test failed", "truncated": false]
      answers["sessions.open#board"] = ["session": root, "entries": [], "seq": 0]
      answers["sessions.open#review"] = ["session": child, "entries": [], "seq": 0]
      return HostModel(
        info: HostInfo(id: "board-gallery", name: "MacBook Pro", kind: .laptop),
        channel: PanelChannel(answers: answers, seed: nil))
    }
  }
#endif
