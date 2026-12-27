import SwiftUI
import YuyuKit

extension SessionModel {
  var boardWork: SessionBoardWork {
    SessionBoardWork(
      id: id, summaries: host.summaries, index: host.homeIndex,
      tasks: session?.id == id ? session?.background ?? [] : [],
      live: host.state.isConnected && host.loaded && host.cachedAt == nil && host.gaps[.sessions] == nil
        && cachedAt == nil && !retryingSnapshot && session?.id == id,
      hasSwarm: hasSwarm)
  }
}

/// The compact face shares the queue's controls. Its hit area stays at least 44 points high.
struct BoardWorkButton: View {
  let work: SessionBoardWork
  let compact: Bool
  let open: () -> Void
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var tasks: Int { work.runningTasks.count }
  private var agents: Int { work.runningAgents.count }
  private var taskText: String {
    tasks == 1
      ? String(localized: "1 background task", table: "Yuyu")
      : String(localized: "\(tasks) background tasks", table: "Yuyu")
  }
  private var agentText: String {
    agents == 1
      ? String(localized: "1 sub-agent", table: "Yuyu")
      : String(localized: "\(agents) sub-agents", table: "Yuyu")
  }
  private var last: String { String(localized: "Last running: \(work.lastCount)", table: "Yuyu") }
  private var label: String {
    let parts =
      work.live
      ? [String(localized: "running"), tasks > 0 ? taskText : "", agents > 0 ? agentText : ""]
      : [String(localized: "Connection lost", table: "Yuyu"), last]
    return ([String(localized: "Board")] + parts).filter { !$0.isEmpty }.joined(separator: ", ")
  }

  var body: some View {
    if work.lastCount > 0 {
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
        Image(systemName: "wifi.slash").foregroundStyle(Palette.ink3)
        if !short { Text("Connection lost", tableName: "Yuyu") }
        Text(verbatim: last)
      } else {
        if !iconsOnly {
          HStack(spacing: 6) {
            Image(systemName: "waveform")
              .symbolEffect(.variableColor.iterative, isActive: !reduceMotion)
            if !short { Text("running").fontWeight(.semibold) }
          }
          .foregroundStyle(scheme == .dark ? Color.orange : Palette.fox)
        }
        if !short { rule }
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
