import Foundation
import Testing

/// Guards the UI convention that status labels render as tinted pills without a leading colored dot,
/// while standalone corner/name dots (such as `ComputerMark` and top-bar computer pills) stay intact.
@Suite struct StatusBadgeStyleTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test func connectionAndStatusLabelsUsePillsWithoutLeadingDots() throws {
    let connectionMarkFiles = [
      "YuyuCode/Home/HomeRowParts.swift",
      "YuyuCode/Hosts/AllComputers.swift",
      "YuyuCode/Hosts/ComputerPage.swift",
      "YuyuCode/Hosts/DevicePages.swift",
      "YuyuCode/Network/ConnectionPage.swift",
      "YuyuCode/Composer/ComposerParts.swift",
      "YuyuCode/Session/SessionBar.swift",
      "YuyuCode/NewSession/NewSessionView.swift",
    ]
    for path in connectionMarkFiles {
      let source = try read(path)
      #expect(
        !source.contains("ConnectionMark("), "\(path) should use Pill instead of ConnectionMark next to status text")
    }

    let hostSignal = try read("YuyuCode/Hosts/HostSignal.swift")
    let capsuleRange = try #require(hostSignal.range(of: "struct ConnectionCapsule"))
    let capsuleSource = String(hostSignal[capsuleRange.lowerBound...])
    #expect(!capsuleSource.contains("ConnectionMark("))

    let homeRowParts = try read("YuyuCode/Home/HomeRowParts.swift")
    #expect(!homeRowParts.contains("ComputerDot("))
    // Home writes a computer's connection as plain text beside its name: no dot, no pill.
    #expect(homeRowParts.contains("return Text(verbatim: host.compactHeaderConnection())"))

    let onboarding = try read("YuyuCode/Welcome/OnboardingSteps.swift")
    let onboardingRowRange = try #require(onboarding.range(of: "private struct OnboardingComputerRow"))
    let onboardingRowEnd = onboarding.range(of: "private struct OnboardingPairBox")!.lowerBound
    let onboardingRowSource = String(onboarding[onboardingRowRange.lowerBound..<onboardingRowEnd])
    #expect(!onboardingRowSource.contains("circle.fill"))
    #expect(onboardingRowSource.contains("Pill("))

    let picker = try read("YuyuCode/Main/ComputerPicker.swift")
    let teamRange = try #require(picker.range(of: "struct TeamPickerLabel"))
    let teamEnd = picker.range(of: "struct DrawerScroll")!.lowerBound
    #expect(!picker[teamRange.lowerBound..<teamEnd].contains("Circle()"))
    let statusStart = try #require(picker.range(of: "private struct ComputerDrawerStatus: View"))
    let status = picker[statusStart.upperBound...]
    let statusEnd = try #require(status.range(of: "\n}"))
    #expect(!status[..<statusEnd.lowerBound].contains("ComputerDot("))

    let botTasks = try read("YuyuCode/Bots/BotTasksView.swift")
    #expect(!botTasks.contains("BotNotDoneStatusDot"))

    let botChannels = try read("YuyuCode/Bots/BotChannelPages.swift")
    #expect(!botChannels.contains("Circle().fill("))

    let sshServers = try read("YuyuCode/Hosts/SshServersPage.swift")
    let sshDotRange = try #require(sshServers.range(of: "struct SshDot"))
    let sshLeaseRange = try #require(sshServers.range(of: "struct SshLeaseRow"))
    #expect(!sshServers[sshDotRange.lowerBound..<sshLeaseRange.lowerBound].contains("Circle()"))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    let waitRange = try #require(sshCards.range(of: "private struct SshWaitingPill"))
    let cmdRange = try #require(sshCards.range(of: "private struct SshCommandBlock"))
    #expect(!sshCards[waitRange.lowerBound..<cmdRange.lowerBound].contains("Circle()"))
  }

  @Test func standaloneCornerAndNameDotsRemainIntact() throws {
    let computersTab = try read("YuyuCode/Hosts/ComputersTab.swift")
    #expect(computersTab.contains("ConnectionMark(signal: signal, size: 7)"))

    let startParts = try read("YuyuCode/Welcome/StartParts.swift")
    #expect(startParts.contains("ConnectionMark(signal: signal"))

    let picker = try read("YuyuCode/Main/ComputerPicker.swift")
    #expect(picker.contains("ComputerDot(host: host, size: 7)"))
  }
}
