import YuyuKit
import SwiftUI

/// The proxy the host's agents and requests go through: the environment's, none, or one set here.
struct ProxyPage: View {
  private enum Choice { case environment, off, custom }

  let host: HostModel
  @State private var choice: Choice
  @State private var url: String
  @State private var noProxy: String
  @State private var failure: String?
  @Environment(\.dismiss) private var dismiss

  init(host: HostModel, proxy: HostSettings.Proxy) {
    self.host = host
    switch proxy {
    case .environment:
      _choice = State(initialValue: .environment)
      _url = State(initialValue: "")
      _noProxy = State(initialValue: "")
    case .off:
      _choice = State(initialValue: .off)
      _url = State(initialValue: "")
      _noProxy = State(initialValue: "")
    case .custom(let url, let noProxy, _):
      _choice = State(initialValue: .custom)
      _url = State(initialValue: url)
      _noProxy = State(initialValue: noProxy)
    }
  }

  var body: some View {
    Form {
      Section {
        ChoiceRow(
          title: Text("Environment & system"),
          note: Text("Uses the proxy \(host.displayName)’s environment or system sets, if any"),
          on: choice == .environment
        ) { choice = .environment }
        ChoiceRow(
          title: Text("No proxy"),
          note: Text("Agents, npx and updates connect directly"),
          on: choice == .off
        ) { choice = .off }
        ChoiceRow(title: Text("Custom"), on: choice == .custom) { choice = .custom }
      }
      if choice == .custom {
        Section {
          TextField("http://proxy.example.com:8080", text: $url)
            .font(Typography.mono(14.5, relativeTo: .body))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .keyboardType(.URL)
        } header: {
          Text("Address")
        }
        Section {
          TextField("localhost, .internal", text: $noProxy)
            .font(Typography.mono(14.5, relativeTo: .body))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        } header: {
          Text("Not through the proxy")
        }
      }
    }
    .formPage(Text("Proxy"))
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button("Save", action: save).disabled(choice == .custom && url.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    }
    .failureAlert($failure)
  }

  private var currentAppliesToBrowser: Bool {
    if case .custom(_, _, let on) = host.admin.settings?.proxy { return on }
    return false
  }

  private func save() {
    let proxy: HostSettings.Proxy =
      switch choice {
      case .environment: .environment
      case .off: .off
      case .custom:
        .custom(
          url: url.trimmingCharacters(in: .whitespaces),
          noProxy: noProxy.trimmingCharacters(in: .whitespaces),
          applyToBrowser: currentAppliesToBrowser)
      }
    Task {
      do {
        try await host.admin.update(HostSettingsPatch().proxy(proxy))
        dismiss()
      } catch {
        failure = error.localizedDescription
      }
    }
  }
}
