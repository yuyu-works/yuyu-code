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
