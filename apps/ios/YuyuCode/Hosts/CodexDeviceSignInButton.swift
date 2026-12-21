import SwiftUI
import YuyuKit

extension HostModel {
  func offersCodexDeviceSignIn(_ agent: AgentStatus) -> Bool {
    info.sharedBy == nil && agent.supportsCodexDeviceSignIn && !agent.isOff && !isOfficialDisabled(for: agent.id)
      && (agent.signIn == "required" || agent.credentialExpired == true || agent.signIn == "expired")
  }
}

struct CodexDeviceSignInButton: View {
  let host: HostModel
  let agent: AgentStatus
  @State private var showing = false

  var body: some View {
    Button(String(localized: "Sign in with a device code", table: "Yuyu")) { showing = true }
      .disabled(!host.state.isConnected)
      .sheet(isPresented: $showing) {
        CodexDeviceSignInSheet(host: host, agent: agent)
      }
  }
}

private struct CodexDeviceSignInSheet: View {
  let host: HostModel
  let agent: AgentStatus
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @State private var request: CodexDeviceSignIn?
  @State private var code: String?
  @State private var failed = false
  @State private var attempt = 0
  @State private var copiedCode = false
  @State private var copiedLink = false

  var body: some View {
    VStack(spacing: 0) {
      SheetHeader(
        title: Text("Sign in with a device code", tableName: "Yuyu"), note: Text("\(agent.name) on \(host.displayName)")
      )
      ScrollView {
        VStack(spacing: 16) {
          if !host.state.isConnected {
            Text("Disconnected from \(host.displayName).")
          } else if failed {
            Text("Couldn't sign in").foregroundStyle(Palette.dangerStrong)
            Button("Try again") { attempt += 1 }.buttonStyle(.secondary(.small))
          } else if let code {
            instructions(code)
          } else {
            DotMatrix(phase: .chase, size: 22, tint: Palette.ink3)
            Text("Starting the sign-in on \(host.displayName)…")
          }
          Text(
            "If prompted, enable device code sign-in in ChatGPT under Settings › Security. For a managed workspace, ask your administrator.",
            tableName: "Yuyu"
          )
          .font(Typography.facts).foregroundStyle(Palette.ink3)
        }
        .padding(20)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
      }
      SheetFooter {
        Button("Cancel") { dismiss() }.buttonStyle(.secondary(.large, fill: true))
        if code != nil {
          Button("Open page") {
            if let url = URL(string: CodexDeviceSignIn.page) { openURL(url) }
          }
          .buttonStyle(.primary(.large, fill: true))
        }
      }
    }
    .presentationDetents([.height(520), .large])
    .yuyuSheet()
    .task(id: attempt) { await signIn() }
    .onChange(of: host.state.isConnected) { _, connected in
      if !connected {
        failed = true
        cancel()
      }
    }
    .onDisappear(perform: cancel)
  }

  @ViewBuilder private func instructions(_ value: String) -> some View {
    Text("Enter this one-time code on the verification page in any browser. Never share the code.", tableName: "Yuyu")
    Text(verbatim: value)
      .font(Typography.mono(32, relativeTo: .largeTitle, weight: .semibold))
      .lineLimit(1).minimumScaleFactor(0.65)
      .privacySensitive()
    Button(copiedCode ? String(localized: "Copied") : String(localized: "Copy code")) {
      UIPasteboard.general.setItems(
        [["public.utf8-plain-text": value]],
        options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(120)])
      copiedCode = true
      copiedLink = false
    }
    .buttonStyle(.secondary(.small))
    Text(verbatim: CodexDeviceSignIn.page).font(Typography.facts)
    Button(copiedLink ? String(localized: "Copied") : String(localized: "Copy link")) {
      UIPasteboard.general.string = CodexDeviceSignIn.page
      copiedLink = true
      copiedCode = false
    }
    .buttonStyle(.secondary(.small))
    HStack {
      DotMatrix(phase: .chase, size: 14, tint: Palette.ink3)
      Text("Waiting for sign-in")
    }
    .font(Typography.facts).foregroundStyle(Palette.ink3)
  }

  private func signIn() async {
    guard !Task.isCancelled, host.state.isConnected else {
      failed = true
      return
    }
    failed = false
    copiedCode = false
    copiedLink = false
    let login = CodexDeviceSignIn(agentId: agent.id)
    request = login
    // Subscribe before sending the request. It completes only when the CLI exits.
    let events = host.events()
    let listener = Task {
      for await event in events {
        guard !Task.isCancelled, request == login else { return }
        if let value = login.code(in: event) {
          code = value
          return
        }
      }
    }
    defer { listener.cancel() }
    do {
      try await login.start(on: host.client)
      guard !Task.isCancelled, request == login else { return }
      request = nil
      code = nil
      dismiss()
      await host.refreshAgents()
    } catch {
      guard !Task.isCancelled, request == login else { return }
      request = nil
      code = nil
      failed = true
    }
  }

  private func cancel() {
    guard let request else { return }
    self.request = nil
    code = nil
    Task { try? await request.cancel(on: host.client) }
  }
}
