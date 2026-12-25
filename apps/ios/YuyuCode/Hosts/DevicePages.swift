import SwiftUI
import YuyuKit

extension PairedDevice {
  /// Its model and its system, as "iPhone 17 Pro · iOS 26.1".
  var platformLine: String {
    [model.isEmpty ? nil : model, systemLine].compactMap { $0 }.joined(separator: " · ")
  }

  /// Its system alone, as "iOS 26.1"; nil when it named none.
  var systemLine: String? {
    let system = DevicePlatform.name(platform)
    return system.isEmpty ? nil : system
  }
}

/// A device's shape, or its system's logo for a computer or a browser.
struct DeviceIcon: View {
  let device: PairedDevice
  var size: CGFloat = 18

  var body: some View {
    if device.kind == "ios" || device.kind == "android" || device.kind == "harmonyos" {
      icon(isTablet ? .tablet : .phone)
    } else if let system {
      HostIcon(HostInfo(id: device.id, name: device.name, kind: .desktop, system: system.name), size: size)
    } else {
      icon(device.kind == "web" ? .globe : .laptop)
    }
  }

  private func icon(_ icon: ImageResource) -> some View {
    Image(icon: icon).font(Typography.icon(size))
  }

  private var isTablet: Bool {
    if DevicePlatform.name(device.platform).lowercased().hasPrefix("ipados") { return true }
    return device.model.localizedCaseInsensitiveContains("ipad")
      || device.model.localizedCaseInsensitiveContains("tablet")
      || device.model.localizedCaseInsensitiveContains("matepad")
  }

  private var system: HostSystem? {
    HostSystem(device.platform) ?? HostSystem(device.model)
  }
}

// MARK: One device

/// A device that can reach a computer: when it was added and last here, what it did there lately,
/// its name, and removing it.
struct DevicePage: View {
  let host: HostModel
  let deviceId: String
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var activity: [DeviceActivity]?
  @State private var renaming = false
  @State private var confirm: Confirmation?
  @State private var failure: String?

  private var device: PairedDevice? { host.admin.remote?.devices.first { $0.id == deviceId } }
  private var isThis: Bool { deviceId == app.deviceId }
  private var model: String { UIDevice.current.model }

  var body: some View {
    Form {
      if let device {
        facts(device)
        lately
        removal(device)
      } else if host.admin.remote != nil {
        Section { Text("This device was removed.").foregroundStyle(Palette.ink3) }
      } else {
        Section { LoadingRow(host: host) }
      }
    }
    .formPage(Text(verbatim: device?.name ?? ""), subtitle: Text("Can reach \(host.displayName)"))
    .toolbar {
      if device != nil, host.isMine || isThis {
        ToolbarItem(placement: .topBarTrailing) {
          Button("Rename") { renaming = true }.disabled(!host.state.isConnected)
        }
      }
    }
    .confirmation($confirm)
    .failureAlert($failure)
    .sheet(isPresented: $renaming) {
      NavigationStack {
        NameEditPage(
          title: String(localized: "Name"), initial: device?.name ?? "",
          note: String(localized: "\(host.displayName) and every device of yours show this name.")
        ) { name in
          try await host.client.renameDevice(deviceId, name: name)
        }
      }
    }
    .task(id: deviceId) { activity = (try? await host.client.deviceActivity(deviceId)) ?? activity ?? [] }
  }

  private func facts(_ device: PairedDevice) -> some View {
    Section {
      LabeledContent("Added", value: Self.day(device.addedAt))
      LabeledContent {
        if host.admin.remote?.online.contains(device.id) == true {
          Pill("Now", tone: .ok)
        } else if let last = device.lastConnectedAt {
          Text(verbatim: HostModel.seen(Date(timeIntervalSince1970: last / 1000)))
        } else {
          Text("Never")
        }
      } label: {
        Text("Last here")
      }
      if isThis, let way = host.reachName(app) { LabeledContent("Comes in by", value: way) }
      if !device.platformLine.isEmpty { LabeledContent("Device", value: device.platformLine) }
    }
  }

  private static func day(_ ms: Double) -> String {
    Date(timeIntervalSince1970: ms / 1000).formatted(date: .abbreviated, time: .omitted)
  }

  private var lately: some View {
    Section {
      if let activity {
        if activity.isEmpty { Text("Nothing in the last 30 days.").foregroundStyle(Palette.ink3) }
        ForEach(Array(activity.prefix(6).enumerated()), id: \.offset) { _, event in
          ActivityRow(event: event, host: host)
        }
        if activity.count > 6 {
          NavigationLink(value: AppRoute.manage(host.id, .activity(deviceId))) {
            LabeledContent("Everything") { Text(activity.count, format: .number) }
          }
        }
      } else {
        FormLoadingRow()
      }
    } header: {
      Text("Last 30 days")
    }
  }

  /// Only this device can be removed from mobile; other devices are removed on the host computer.
  @ViewBuilder private func removal(_ device: PairedDevice) -> some View {
    if isThis {
      Section {
        Button(role: .destructive) {
          askRemoveSelf(device)
        } label: {
          TwoLineLabel(
            title: Text("Remove this \(model)…"),
            note: Text("Its key stops working at once"), icon: .unlink)
        }
        .labelStyle(DangerLabelStyle())
        .disabled(!host.state.isConnected)
      }
    } else if host.isMine {
      Section {
      } footer: {
        FormFootnoteMark { Text("Remove it at \(host.displayName) itself, in Settings, Remote access.") }
      }
    }
  }

  private func askRemoveSelf(_ device: PairedDevice) {
    confirm = Confirmation(
      title: String(localized: "Remove this \(model)?"),
      message: String(
        localized:
          "This \(model) will disconnect from \(host.displayName) right away and its saved sessions will be cleared. To use \(host.displayName) again, pair it from Settings › Remote access or with kettu pair."
      ),
      action: String(localized: "Remove")
    ) { removeDevice(device) }
  }

  private func removeDevice(_ device: PairedDevice) {
    Task {
      do {
        try await host.client.removeDevice(device.id)
        dismiss()
      } catch {
        failure = error.localizedDescription
      }
    }
  }
}

/// A moment in a device's history: "9:14" today, "Sun" this week, else "Nov 2".
enum ActivityTime {
  static func text(_ ms: Double, now: Date = .now) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return String(localized: "Yesterday") }
    if now.timeIntervalSince(date) < 6 * 86_400 { return date.formatted(.dateTime.weekday(.abbreviated)) }
    return date.formatted(.dateTime.month(.abbreviated).day())
  }
}

/// One thing a device did: what, by session title or project, and when; never content.
private struct ActivityRow: View {
  let event: DeviceActivity
  let host: HostModel

  var body: some View {
    LabeledContent {
      Text(verbatim: ActivityTime.text(event.at))
    } label: {
      Label {
        Text(verbatim: text).lineLimit(1)
      } icon: {
        Image(icon: icon)
      }
    }
    .accessibilityElement(children: .combine)
  }

  private var title: String { event.title ?? String(localized: "New session") }
  private var project: String { event.projectPath.map(host.projectName) ?? "" }

  private var icon: ImageResource {
    switch event.kind {
    case "paired": .link
    case "connected": .plug
    case "renamed": .rename
    case "removed", "session-deleted": .trash
    case "session-created": .newSession
    case "session-archived": .archive
    default: .terminal
    }
  }

  private var text: String {
    switch event.kind {
    case "paired": String(localized: "Paired")
    case "connected": String(localized: "Connected")
    case "renamed": String(localized: "Renamed to \(event.to ?? "")")
    case "removed": String(localized: "Removed")
    case "session-created": String(localized: "Started \(title)")
    case "session-archived": String(localized: "Archived \(title)")
    case "session-deleted": String(localized: "Deleted \(title)")
    case "terminal-opened": String(localized: "Opened a terminal in \(project)")
    case "terminal-closed": String(localized: "Closed a terminal in \(project)")
    default: event.kind
    }
  }
}

/// Everything a device did in the last 30 days, newest first.
struct DeviceActivityPage: View {
  let host: HostModel
  let deviceId: String
  @State private var activity: [DeviceActivity]?

  var body: some View {
    Form {
      Section {
        if let activity {
          ForEach(Array(activity.enumerated()), id: \.offset) { _, event in
            ActivityRow(event: event, host: host)
          }
        } else {
          FormLoadingRow()
        }
      } footer: {
        FormFootnoteMark {
          Text("Kept for 30 days: connections, terminals, and sessions by their titles, never what was said or run.")
        }
      }
    }
    .formPage(Text("Last 30 days"), computer: host)
    .task { activity = try? await host.client.deviceActivity(deviceId) }
  }
}

