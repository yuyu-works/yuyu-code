import YuyuKit
import SwiftUI

/// The rest of a computer's settings: its proxy, finding out what went wrong there, what it
/// publishes and hands its agents, and its name and place on this device.
struct AdvancedPage: View {
  let host: HostModel
  @State private var asking: ComputerAsk?
  @State private var failure: String?
  @State private var notice: String?

  private var admin: HostAdminModel { host.admin }

  var body: some View {
    Form {
      if let settings = admin.settings {
        Section {
          NavigationLink {
            ProxyPage(host: host, proxy: settings.proxy)
          } label: {
            LabeledContent {
              Text(verbatim: proxyValue(settings.proxy)).lineLimit(1)
            } label: {
              Label("Proxy", image: .globe)
            }
          }
        } header: {
          Text("Network")
        }
        HostDiagnosticsSections(
          host: host,
          settings: settings,
          onNotice: { message in
            withAnimation { notice = message }
          },
          onFailure: { failure = $0 }
        )
        Section {
          NavigationLink {
            SharingSettingsPage(host: host)
          } label: {
            LabeledContent {
              if let sharing { Text(verbatim: sharing).lineLimit(1) }
            } label: {
              Label("Sharing", image: .share)
            }
          }
          kettuTools(settings)
        } header: {
          Text("Kettu on this computer")
        }
        Section {
          Button {
            asking = ComputerAsk(host: host, kind: .rename)
          } label: {
            ChevronRow {
              Label("Name", image: .rename).foregroundStyle(Palette.ink)
              Spacer()
              Text(verbatim: admin.remote?.hostName ?? host.info.name).foregroundStyle(Palette.ink2).lineLimit(1)
            }
          }
          Button(role: .destructive) {
            asking = ComputerAsk(host: host, kind: .remove)
          } label: {
            Label("Remove from this \(UIDevice.current.model)…", image: .unlink)
          }
          .labelStyle(DangerLabelStyle())
        }
      } else {
        Section { LoadingRow(host: host) }
      }
    }
    .formPage(Text("Advanced"), computer: host)
    .overlay(alignment: .bottom) {
      if let notice {
        ToastPill(icon: .check, text: Text(verbatim: notice))
          .padding(.bottom, 24)
          .transition(.move(edge: .bottom).combined(with: .opacity))
          .task(id: notice) {
            AccessibilityNotification.Announcement(notice).post()
            try? await Task.sleep(for: .seconds(4))
            withAnimation { self.notice = nil }
          }
      }
    }
    .animation(.snappy, value: notice)
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .computerAsks($asking)
    .failureAlert($failure)
  }

  private func kettuTools(_ settings: HostSettings) -> some View {
    let summary = settings.kettuToolsSummary(for: host.setUpAgents.map(\.id))
    return NavigationLink {
      KettuToolsPage(host: host)
    } label: {
      LabeledContent {
        if let value = kettuToolsValue(summary) {
          Text(verbatim: value).lineLimit(1)
        }
      } label: {
        TwoLineLabel(
          title: Text("Kettu tools"), note: Text("Plans, artifacts and sessions for agents"), icon: .plug)
      }
    }
  }

  private func kettuToolsValue(_ summary: HostSettings.KettuToolsSummary) -> String? {
    switch summary {
    case .allOn: String(localized: "On")
    case .allOff: String(localized: "Off")
    case .partial(let on, let total): String(localized: "\(on) of \(total) on")
    case .noAgents: nil
    }
  }

  private var sharing: String? {
    if admin.details?.sharing == false { return String(localized: "Not on \(host.displayName)") }
    return admin.sharing?.auto.map { $0.enabled ? String(localized: "On") : String(localized: "Off") }
  }

  private func proxyValue(_ proxy: HostSettings.Proxy) -> String {
    switch proxy {
    case .environment: String(localized: "Environment & system")
    case .off: String(localized: "No proxy")
    case .custom(let url, _, _): url
    }
  }
}

/// Per-agent Kettu MCP server switches under Advanced › Kettu tools.
private struct KettuToolsPage: View {
  let host: HostModel
  @State private var saving = false
  @State private var failure: String?

  private var admin: HostAdminModel { host.admin }

  var body: some View {
    Form {
      if let settings = admin.settings {
        let agents = host.setUpAgents
        let off = settings.mcp.kettu.off
        let missing = host.missing(of: [.agents])
        if let missing {
          Section {
            SetRow(Text("Couldn't load \(missing)"), lead: .icon(.alert)) {
              Button("Retry") { host.retry() }.buttonStyle(.secondary(.small)).disabled(host.readingLists)
            }
          }
        }
        if !agents.isEmpty {
          Section {
            ForEach(agents, id: \.id) { agent in
              SetSwitch(
                Text(verbatim: agent.name), lead: .agent(agent.id),
                on: Binding(
                  get: { !off.contains(agent.id) },
                  set: { on in setAgent(agent.id, on: on) }))
            }
          } footer: {
            FormFootnoteMark { Text("Plans, artifacts and sessions for agents") }
          }
          .disabled(!host.state.isConnected || saving)
        } else if missing == nil {
          Section {
            SetRow(
              Text("No agents yet"),
              note: Text("Install a harness on \(host.displayName) and its agent shows here."),
              lead: .icon(.robot))
          }
        }
      } else {
        Section { LoadingRow(host: host) }
      }
    }
    .formPage(Text("Kettu tools"), computer: host)
    .failureAlert($failure)
  }

  private func setAgent(_ agentId: String, on: Bool) {
    guard !saving, let settings = admin.settings else { return }
    let next = settings.kettuServerOff(setting: agentId, on: on)
    saving = true
    Task {
      defer { saving = false }
      do {
        try await admin.update(HostSettingsPatch().kettuServerOff(next))
      } catch {
        failure = error.localizedDescription
      }
    }
  }
}
