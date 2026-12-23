import YuyuKit
import SwiftUI

/// Home's opening (`.hello`): the greeting with the account's name, or the chosen computer's name,
/// then how things stand: what needs the user and what runs, each after its agents' marks, and
/// what is ready to deliver.
struct HomeGreeting: View {
  enum Line {
    /// No session on any computer yet.
    case empty
    /// No computer answers yet: those being reached, or the only one shown and not reached.
    case reaching([HostModel])
    /// How many requests wait for the user, how many sessions and tasks run, with the agents of
    /// each, and how many are ready to deliver; `host` is the one computer shown, whose
    /// connection ends the line.
    case status(
      requests: Int, requestAgents: [String], running: Int, runningAgents: [String], ready: Int, host: HostModel?)
  }

  let line: Line
  /// The computer Home is filtered to, which the title names instead of the greeting.
  var chosen: HostModel?
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    TabHello(title: title) {
      Group {
        if typeSize > .large {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 5) { second(wraps: false) }
            // Large text would cut every count short on one line.
            WrapLayout(spacing: 14, lineSpacing: 4) { second(wraps: true) }
              .lineLimit(nil)
              .multilineTextAlignment(.leading)
          }
        } else {
          HStack(spacing: 5) { second(wraps: false) }
        }
      }
      .frame(minHeight: 22)
      .accessibilityElement(children: .combine)
    }
    .padding(.top, 6)
  }

  private var title: Text {
    if let chosen { return Text("On \(chosen.displayName)") }
    let name = app.account.account?.profile.name
    return Text(verbatim: Greeting.hello(at: .now, name: name))
  }

  /// What the line holds, with a dot between its parts; when it wraps, each part stays together and
  /// the space between them takes the dots' place.
  @ViewBuilder private func second(wraps: Bool) -> some View {
    switch line {
    case .empty:
      Text("No sessions yet")
    case .reaching(let hosts):
      part(wraps) {
        ConnectionMark(signal: hosts.first?.signal ?? .connecting, size: 9).frame(width: 14)
        if hosts.count == 1, let host = hosts.first {
          if host.signal.isBusy {
            Text("Connecting to \(host.displayName)…").foregroundStyle(Palette.ink2)
          } else {
            Text(verbatim: "\(host.displayName) · \(host.pickerConnection())").foregroundStyle(Palette.ink2)
          }
        } else if hosts.contains(where: { !$0.signal.isBusy }) {
          Text("None of your computers is connected").foregroundStyle(Palette.ink2)
        } else {
          Text("Connecting to \(hosts.count) computers…").foregroundStyle(Palette.ink2)
        }
      }
    case .status(let requests, let requestAgents, let running, let runningAgents, let ready, let host):
      let counts = requests > 0 || running > 0 || ready > 0
      if !counts && host == nil {
        Text("Nothing needs you here")
      }
      if requests > 0 {
        part(wraps) {
          marks(requestAgents)
          Text("\(requests) need you").foregroundStyle(Palette.ink).fontWeight(.medium)
        }
      }
      if running > 0 {
        if requests > 0, !wraps { dot }
        part(wraps) {
          marks(runningAgents)
          Text("\(running) running").foregroundStyle(Palette.ink).fontWeight(.medium)
            .contentTransition(.numericText())
        }
      }
      if ready > 0 {
        if requests > 0 || running > 0, !wraps { dot }
        Text("\(ready) ready")
      }
      if let host {
        if counts, !wraps { dot }
        part(wraps) {
          ComputerDot(host: host, size: 9).frame(width: 14)
          if host.signal == .reconnecting {
            TimelineView(.periodic(from: .now, by: 30)) { context in
              Text(verbatim: host.pickerConnection(at: context.date))
                .foregroundStyle(Palette.ink2)
            }
          } else {
            Text(verbatim: host.pickerConnection())
              .foregroundStyle(host.needsKettuUpdate ? Palette.warning : Palette.ink2)
          }
        }
      }
    }
  }

  @ViewBuilder private func part<Content: View>(_ wraps: Bool, @ViewBuilder content: () -> Content) -> some View {
    if wraps { HStack(spacing: 5, content: content) } else { content() }
  }

  private var dot: some View { Text(verbatim: "·").foregroundStyle(Palette.ink3) }

  /// One mark per harness, however many of its sessions there are, drawn bare as the line's own.
  private func marks(_ agents: [String]) -> some View {
    var seen: Set<String> = []
    let shown = agents.filter { seen.insert(AgentMark.harness($0)).inserted }
    return HStack(spacing: 2) {
      ForEach(shown.prefix(3), id: \.self) { agent in AgentMark(agent, size: 16) }
    }
  }
}

/// The greeting for the time of day, with the account's name when there is one, as the desktop's
/// New session says it.
enum Greeting {
  static func hello(at date: Date, name: String? = nil) -> String {
    let hour = Calendar.current.component(.hour, from: date)
    let hello =
      switch hour {
      case 5..<12: String(localized: "Good morning")
      case 12..<18: String(localized: "Good afternoon")
      case 18..<23: String(localized: "Good evening")
      default: String(localized: "Up late")
      }
    guard let name = name?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return hello }
    return String(localized: "\(hello), \(name)")
  }
}
