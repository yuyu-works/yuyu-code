import SwiftUI
import YuyuKit

extension SessionBoardWork {
  static func taskText(_ tasks: Int) -> String {
    tasks == 1
      ? String(localized: "1 background task", table: "Yuyu")
      : String(localized: "\(tasks) background tasks", table: "Yuyu")
  }
  static func agentText(_ agents: Int) -> String {
    agents == 1
      ? String(localized: "1 sub-agent", table: "Yuyu")
      : String(localized: "\(agents) sub-agents", table: "Yuyu")
  }
  func statusLabel(onBoard: Bool = false) -> String {
    switch status {
    case .live: String(localized: "running")
    case .updating: String(localized: "Updating…")
    case .connecting: onBoard ? String(localized: "Connecting…") : String(localized: "Connecting")
    case .lost:
      onBoard
        ? String(localized: "Reconnect to update the board.", table: "Yuyu")
        : String(localized: "Connection lost", table: "Yuyu")
    }
  }

  var lastLabel: String {
    unnamed
      ? String(localized: "Previously running", table: "Yuyu")
      : String(localized: "Last running: \(lastCount)", table: "Yuyu")
  }

  var unlistedLabel: String? {
    if unnamed { return String(localized: "Still running in background") }
    let tasks = taskCount - runningTasks.count
    let agents = agentCount - runningAgents.count
    let parts = [tasks > 0 ? Self.taskText(tasks) : nil, agents > 0 ? Self.agentText(agents) : nil]
    let items = parts.compactMap { $0 }.joined(separator: " · ")
    return items.isEmpty ? nil : String(localized: "No details yet · \(items)", table: "Yuyu")
  }
}

/// The compact face shares the queue's controls. Its hit area stays at least 44 points high.
struct BoardWorkButton: View {
  let work: SessionBoardWork
  let compact: Bool
  let open: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var tasks: Int { work.taskCount }
  private var agents: Int { work.agentCount }
  private var taskText: String { SessionBoardWork.taskText(tasks) }
  private var agentText: String { SessionBoardWork.agentText(agents) }
  private var last: String { work.lastLabel }
  private var label: String {
    let parts =
      work.live
      ? [String(localized: "running"), tasks > 0 ? taskText : "", agents > 0 ? agentText : ""]
      : [work.statusLabel(), last]
    return ([String(localized: "Board")] + parts).filter { !$0.isEmpty }.joined(separator: ", ")
  }

  var body: some View {
    if work.hasWork {
      Button(action: open) {
        ViewThatFits(in: .horizontal) {
          if !compact { face(short: false, iconsOnly: false).fixedSize() }
          face(short: true, iconsOnly: false).fixedSize()
          face(short: true, iconsOnly: true).minimumScaleFactor(0.8)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text(verbatim: label))
    }
  }

  private func face(short: Bool, iconsOnly: Bool) -> some View {
    HStack(spacing: short ? 7 : 11) {
      if !work.live {
        Image(systemName: work.status == .lost ? "wifi.slash" : "arrow.clockwise").foregroundStyle(Palette.ink3)
        if !short { Text(verbatim: work.statusLabel()) }
        Text(verbatim: last)
      } else {
        if !iconsOnly || work.unnamed {
          HStack(spacing: 6) {
            Image(systemName: "waveform")
              .symbolEffect(.variableColor.iterative, isActive: !reduceMotion)
            if !short || work.unnamed { Text("running").fontWeight(.semibold) }
          }
          .foregroundStyle(Palette.fox)
        }
        if !short && !work.unnamed { rule }
        if tasks > 0 {
          HStack(spacing: 4) {
            if !short || iconsOnly { Image(icon: .terminal).foregroundStyle(Palette.ink3) }
            Text(
              verbatim: iconsOnly
                ? String(tasks) : short ? String(localized: "Tasks \(tasks)", table: "Yuyu") : taskText)
          }
        }
        if short && tasks > 0 && agents > 0 { rule }
        if agents > 0 {
          HStack(spacing: 4) {
            if !short || iconsOnly { Image(icon: .subagent).foregroundStyle(Palette.ink3) }
            Text(
              verbatim: iconsOnly
                ? String(agents) : short ? String(localized: "Agents \(agents)", table: "Yuyu") : agentText)
          }
        }
      }
      if !iconsOnly { Image(icon: .chevronUp).font(Typography.icon(13)).foregroundStyle(Palette.ink3) }
    }
    .font(Typography.scaled(short ? 13 : 14, .medium, relativeTo: .subheadline))
    .monospacedDigit()
    .lineLimit(1)
    .foregroundStyle(Palette.ink)
    .padding(.horizontal, short ? 10 : 15)
    .frame(minHeight: short ? 32 : 44)
    .background(Palette.card, in: Capsule())
    .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.6))
    .shadow(color: .black.opacity(0.08), radius: short ? 4 : 7, y: 2)
  }

  private var rule: some View { Rectangle().fill(Palette.line).frame(width: 1, height: 13) }
}
