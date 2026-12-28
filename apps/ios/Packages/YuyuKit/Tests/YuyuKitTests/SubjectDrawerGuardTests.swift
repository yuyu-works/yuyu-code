import Foundation
import Testing

@testable import YuyuKit

/// Guards against SubjectDrawer TOCTOU where the active request changes while a drawer stays open.
@Suite struct SubjectDrawerGuardTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test func openedSubjectBlocksSendAndDismissesWhenRequestChanges() {
    let opened = OpenedSubject(requestKey: "e1:req-safe", subject: AskedSubject(command: "ls -la"), answered: true)
    #expect(opened.matches(currentRequestKey: "e1:req-safe"))
    #expect(!opened.matches(currentRequestKey: "e2:req-danger"))
    #expect(!opened.matches(currentRequestKey: "e1:req-new"))

    var sent = 0
    var dismissed = 0
    let staleAccepted = opened.performIfCurrent(
      currentRequestKey: "e2:req-danger",
      dismiss: { dismissed += 1 },
      send: { sent += 1 }
    )
    #expect(!staleAccepted)
    #expect(sent == 0)
    #expect(dismissed == 1)

    let freshAccepted = opened.performIfCurrent(
      currentRequestKey: "e1:req-safe",
      dismiss: { dismissed += 1 },
      send: { sent += 1 }
    )
    #expect(freshAccepted)
    #expect(sent == 1)
    #expect(dismissed == 1)
  }

  private func move(to destination: String, time: Int = 1) throws -> ToolEntry {
    let entry = ThreadEntry(json: [
      "kind": "tool", "id": "move", "toolKind": "move", "title": "Move file",
      "status": "pending", "updatedAt": .int(time),
      "locations": [["path": "a"]],
      "content": [["type": "diff", "path": "a", "oldText": "old", "newText": "new"]],
      "rawInput": .string(#"{"from":"a","to":"\#(destination)"}"#),
      "permission": [
        "requestId": "req", "options": [["id": "once", "kind": "allow_once", "name": "Allow once"]],
      ],
    ])
    guard case .tool(let tool) = entry else { throw CocoaError(.coderInvalidValue) }
    return tool
  }

  @Test func changedDestinationInvalidatesDrawerAndPendingAnswer() throws {
    let first = try move(to: "b")
    let next = try move(to: "c")
    var current = first
    var sends = 0
    func open() -> OpenedSubject {
      OpenedSubject(requestKey: current.permissionReviewKey, subject: AskedSubject(current), answered: true)
    }
    func answer(_ opened: OpenedSubject, authenticate: () -> Void = {}) {
      opened.performIfCurrent(currentRequestKey: current.permissionReviewKey, dismiss: {}) {
        authenticate()
        guard opened.matches(currentRequestKey: current.permissionReviewKey) else { return }
        sends += 1
      }
    }
    let opened = open()
    current = next
    answer(opened)
    #expect(sends == 0)
    current = first
    answer(opened) { current = next }
    #expect(sends == 0)
    answer(open())
    #expect(sends == 1)
    let refreshed = try move(to: "c", time: 2)
    answer(open()) { current = refreshed }
    #expect(sends == 2)
  }

  @Test func permissionReviewTracksTargetsDiffsAndOptionsButNotProgress() throws {
    let initial = try move(to: "b")
    let key = initial.permissionReviewKey
    var tool = initial
    tool.status = .inProgress
    tool.content.append(.markdown("Progress"))
    #expect(tool.permissionReviewKey == key)
    tool.locations.removeAll()
    #expect(tool.permissionReviewKey != key)
    tool = initial
    tool.content.removeAll()
    #expect(tool.permissionReviewKey != key)
    tool = initial
    tool.permission?.options.removeAll()
    #expect(tool.permissionReviewKey != key)
  }

  @Test func drawersAndPermissionRepliesCheckLiveContent() throws {
    for path in ["Requests/RequestCard", "Requests/RequestDock", "Session/RequestCards"] {
      let view = try read("YuyuCode/\(path).swift")
      #expect(view.contains("requestKey: request.scrollKey"))
      #expect(view.contains(".onChange(of: request.scrollKey)"))
      #expect(view.contains("currentKey: { answerer.currentKey(for: request) }"))
    }
    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    #expect(choices.contains("answerer.permission(requestId, once, reviewed: tool)"))
    #expect(choices.contains("answerer.permission(requestId, option, reviewed: tool)"))
    let answerer = try read("YuyuCode/Requests/RequestAnswerer.swift")
    let prompt = try #require(answerer.range(of: "guard await AppLock.mayAuthorize("))
    let send = try #require(answerer[prompt.upperBound...].range(of: "sent()"))
    #expect(answerer[prompt.upperBound..<send.lowerBound].contains("isStillOpen(check)"))
    #expect(answerer.contains("case .permission(let tool):"))
    #expect(answerer.contains("currentKey(for: .permission(tool)) == tool.permissionReviewKey"))
  }

  @Test func changedPermissionsExplainWhyTheAnswerStopped() throws {
    let source = try read("YuyuCode/Requests/RequestAnswerer.swift")
    let start = try #require(source.range(of: "private func send("))
    let prompt = try #require(source.range(of: "guard await AppLock.mayAuthorize("))
    let sent = try #require(source[prompt.upperBound...].range(of: "sent()"))
    let retry = try #require(source[sent.upperBound...].range(of: "try await call(fallbackHost.client"))
    let message = "This request changed. Review it and confirm again."
    #expect(source.contains("failed(String(localized: \"\(message)\", table: \"Yuyu\"))"))
    #expect(source[start.upperBound..<prompt.lowerBound].contains("!isStillOpen(check) { return requestChanged() }"))
    #expect(
      source[prompt.upperBound..<sent.lowerBound].contains("guard isStillOpen(check) else { return requestChanged() }"))
    #expect(source[sent.upperBound..<retry.lowerBound].contains("!isStillOpen(check) { return requestChanged() }"))
  }

  @Test func allFiveSubjectDrawerCallSitesBindRequestKeyDismissOnChangeAndGuardAnswers() throws {
    let dock = try read("YuyuCode/Requests/RequestDock.swift")
    #expect(dock.contains("@State private var shown: OpenedSubject?"))
    #expect(dock.contains(".onChange(of: request.drawerKey)"))
    #expect(dock.contains(".guarded("))
    #expect(dock.contains("stillCurrent:"))
    // SshExecDock mounted inside RequestDock must carry .id(entry.id) to reset state on switch.
    let sshDockStart = try #require(dock.range(of: "case .sshExec(let entry):"))
    let sshRolloutStart = try #require(dock.range(of: "case .sshRollout(let entry):"))
    #expect(dock[sshDockStart.lowerBound..<sshRolloutStart.lowerBound].contains(".id(entry.id)"))

    let card = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(card.contains("@State private var shownSubject: OpenedSubject?"))
    #expect(card.contains(".onChange(of: request.drawerKey)"))
    #expect(card.contains(".guarded("))

    let permCard = try read("YuyuCode/Session/RequestCards.swift")
    #expect(permCard.contains("@State private var shownSubject: OpenedSubject?"))
    #expect(permCard.contains(".onChange(of: request.drawerKey)"))
    #expect(permCard.contains(".guarded("))

    let ssh = try read("YuyuCode/Session/SshSessionCards.swift")
    let approvalStart = try #require(ssh.range(of: "struct SshExecApprovalCard:"))
    let approvalEnd = try #require(ssh.range(of: "private struct SshExecHeaderView:"))
    let approvalSource = String(ssh[approvalStart.lowerBound..<approvalEnd.lowerBound])
    #expect(approvalSource.contains("@State private var shownSubject: OpenedSubject?"))
    #expect(approvalSource.contains(".onChange(of: entry.id)"))
    #expect(approvalSource.contains(".guarded("))

    let execDockStart = try #require(ssh.range(of: "struct SshExecDock<Trail: View>:"))
    let rolloutDockStart = try #require(ssh.range(of: "struct SshRolloutDock<Trail: View>:"))
    let execDockSource = String(ssh[execDockStart.lowerBound..<rolloutDockStart.lowerBound])
    #expect(execDockSource.contains("@State private var shownSubject: OpenedSubject?"))
    #expect(execDockSource.contains(".onChange(of: entry.id)"))
    #expect(execDockSource.contains(".guarded("))
  }
}
