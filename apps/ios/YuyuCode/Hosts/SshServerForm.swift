import YuyuKit
import SwiftUI
import UniformTypeIdentifiers

/// The fields of a server being added: where it is, how to sign in, and the rest under More
/// options. Connect tries it before anything counts as added.
struct SshServerForm: View {
  let model: SshServersModel
  let addition: SshServerAddition

  @State private var address = ""
  @State private var port = "22"
  @State private var user = ""
  @State private var name = ""
  @State private var signIn = SshSignIn()
  @State private var more = false
  @State private var jump: String?
  @State private var groups = ""
  @State private var note = ""
  @State private var production = false

  private var portNumber: Int? { Int(port).flatMap { (1...65535).contains($0) ? $0 : nil } }
  private var ready: Bool {
    !address.trimmed.isEmpty && !user.trimmed.isEmpty && portNumber != nil && signIn.ready
  }

  var body: some View {
    content.onChange(of: addition.serverSaved) {
      guard addition.serverSaved else { return }
      signIn.password = ""
      signIn.keyText = ""
      signIn.passphrase = ""
    }
  }

  @ViewBuilder private var content: some View {
    if case .confirm(let probe) = addition.phase, let target = addition.target {
      ScrollView {
        Text(verbatim: target)
          .yuyuFont(.mono(13, relativeTo: .footnote))
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 16)
        SshKeyBody(
          model: model, probe: probe, busy: false, failure: .constant(nil),
          refuse: addition.refuse, trust: probe.status == .mismatch ? nil : { _ = addition.trust() })
      }
      .yuyuProtectedSurface()
    } else {
      fields
    }
  }

  private var fields: some View {
    ScrollView {
      VStack(spacing: 0) {
        SetFieldCard {
          SetField(
            Text("Address"), prompt: Text(verbatim: "server.example.com"), text: $address, mono: false, keyboard: .URL)
          SetField(Text("Port"), prompt: Text(verbatim: "22"), text: $port, keyboard: .numberPad)
          SetField(Text("User"), prompt: Text(verbatim: "root"), text: $user, keyboard: .asciiCapable)
          SetField(Text("Name"), text: $name)
        }
        .onChange(of: address) { _, text in split(text) }
        SetNote(
          Text(
            "You can also paste \(Text(verbatim: "root@1.2.3.4:2222")) and it is split for you."))
        SetGroupTitle(Text("Sign in with"))
        // A file picked earlier can finish loading after the server was saved.
        SshSignInFields(
          model: model, signIn: Binding(get: { signIn }, set: { if !addition.serverSaved { signIn = $0 } }))
        SetFieldCard {
          SetAction(chevron: !more) {
            withAnimation(.snappy) { more.toggle() }
          } row: {
            SetRow(Text("More options"), note: more ? nil : Text("Jump host, group, production")) {}
          }
          .buttonStyle(.plain)
          if more { options }
        }
        .padding(.top, 18)
      }
      .disabled(!addition.canConnect)
      .padding(.bottom, 20)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 10) {
        if let refusal = addition.phase.message(on: model.host) {
          Banner(tone: .bad, icon: .alertCircle) { Text(verbatim: refusal) }
        }
        if case .refused = addition.phase {
          Button("Keep it anyway") { submit(keeping: true) }
            .disabled(!ready)
            .buttonStyle(.ghost(.regular))
        }
        Button {
          submit(keeping: false)
        } label: {
          if addition.phase.busy {
            ProgressView().controlSize(.small)
          } else {
            Text("Connect and add")
          }
        }
        .buttonStyle(.primary(.large, fill: true))
        .disabled(!ready || !addition.canConnect)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .background(Palette.desk)
    }
  }

  @ViewBuilder private var options: some View {
    if !model.servers.isEmpty {
      SetMenu(
        Text("Jump host"),
        value: jump.flatMap(model.server).map { Text(verbatim: $0.title) } ?? Text("None")
      ) { SshJump.items(model, chosen: jump, except: nil) { jump = $0 } }
      .buttonStyle(.plain)
    }
    SetField(Text("Group"), text: $groups)
    SetField(Text("What for"), text: $note)
    SetSwitch(Text("Production"), note: Text("Marks it wherever it shows"), on: $production)
  }

  private func split(_ text: String) {
    guard let pasted = SshAddress(pasted: text), text.contains("@") else { return }
    address = pasted.host
    if let number = pasted.port { port = String(number) }
    if let login = pasted.user { user = login }
  }

  private func submit(keeping: Bool) {
    // A port typed after the address, rather than pasted with it.
    if let typed = SshAddress(pasted: address), let number = typed.port {
      address = typed.host
      port = String(number)
    }
    guard ready, let portNumber else { return }
    let title = name.trimmed
    let label = title.isEmpty ? "\(user.trimmed)@\(address.trimmed)" : title
    let alias = SshAddress.alias(name: title, host: address.trimmed, taken: Set(model.servers.map(\.alias)))
    var input = SshServerUpsertInput(
      alias: alias, host: address.trimmed, port: portNumber, username: user.trimmed,
      groups: groups.split(separator: ",").map { String($0).trimmed }.filter { !$0.isEmpty },
      tier: production ? .production : .standard, note: note.trimmed, jumpServerId: jump, credentialId: signIn.kept)
    if !title.isEmpty, title != alias { input.name = title }
    let credential = signIn.kept == nil ? signIn.input(name: label) : nil
    if keeping {
      addition.keep(input, credential: credential)
    } else {
      addition.connect(input, credential: credential)
    }
  }
}

extension SshServerAddition.Phase {
  var busy: Bool { self == .probing || self == .saving }

  @MainActor func message(on host: HostModel) -> String? {
    switch self {
    case .refused(_, .some(let reason)):
      switch reason {
      case .jumpChanged: yuyuText("The jump host’s key has changed. Check its fingerprint first.")
      case .jumpUnverified: yuyuText("Check and trust the jump host’s fingerprint first.")
      case .jumpFailed: yuyuText("Couldn’t connect through the jump host. Check its connection first.")
      case .untrustedKey: yuyuText("The computer doesn’t trust this host key. Check the server’s fingerprint.")
      case .unreadableHosts: yuyuText("The computer couldn’t read its known hosts file.")
      case .unreadableKey: yuyuText("The computer couldn’t read the SSH key file.")
      case .agentUnavailable: yuyuText("The SSH agent isn’t available on the computer.")
      }
    case .refused(.authFailed, nil): String(localized: "It refused the sign-in. Check the user and the password or key.")
    case .refused(.mismatch, nil): String(localized: "Its host key has changed")
    case .refused(.unreachable, nil): String(localized: "It can't be reached from \(host.displayName).")
    case .refused: String(localized: "Can't connect")
    case .failed: yuyuText("Couldn’t save this server. Try again.")
    case .unconfirmed: yuyuText("Check SSH servers and sign-ins on \(host.displayName). The save wasn’t confirmed.")
    case .loginLeft: yuyuText("The server wasn’t saved. The sign-in may still be on \(host.displayName).")
    case .trustFailed: yuyuText("Server saved on \(host.displayName). Check its fingerprint before connecting.")
    default: nil
    }
  }
}

/// The servers another one can be reached through.
enum SshJump {
  static func items(
    _ model: SshServersModel, chosen: String?, except id: String?, pick: @escaping (String?) -> Void
  ) -> [PopItem] {
    [.row(String(localized: "None"), on: chosen == nil) { pick(nil) }]
      + model.servers.filter { $0.id != id && $0.jumpServerId != id }.map { server in
        .row(server.title, icon: .server, value: server.host, on: server.id == chosen) { pick(server.id) }
      }
  }
}

/// How to sign in to a server: one kept on the computer already, or a password, a key or an SSH
/// agent given now.
struct SshSignIn {
  enum Kind: Hashable { case password, key, agent }

  struct Saved { let id: String }

  var kind = Kind.password
  /// One the computer already keeps.
  var kept: String?
  var password = ""
  /// A key's text, pasted or read from a file here.
  var keyText = ""
  /// A key's place on the computer.
  var keyFile = ""
  var fromFile = true
  var passphrase = ""
  var provider = SshAgentProvider.system
  var socket = ""

  var ready: Bool {
    if kept != nil { return true }
    switch kind {
    case .password: return !password.isEmpty
    case .key: return fromFile ? !keyFile.trimmed.isEmpty : !keyText.trimmed.isEmpty
    case .agent: return provider != .custom || !socket.trimmed.isEmpty
    }
  }

  func save(on host: HostModel, name: String, replacing id: String?) async throws -> Saved {
    if let kept { return Saved(id: kept) }
    return Saved(id: try await host.client.upsertSshCredential(input(name: name, replacing: id)).id)
  }

  func input(name: String, replacing id: String? = nil) -> SshCredentialUpsertInput {
    var input = SshCredentialUpsertInput(id: id, name: name, authType: .managedPassword)
    switch kind {
    case .password: input.password = password
    case .key where fromFile:
      input.authType = .keyFile
      input.keyFilePath = keyFile.trimmed
      input.passphrase = passphrase.isEmpty ? nil : passphrase
    case .key:
      input.authType = .managedKey
      input.privateKey = keyText
      input.passphrase = passphrase.isEmpty ? nil : passphrase
    case .agent:
      input.authType = .sshAgent
      input.agentProvider = provider
      input.agentSocketPath = provider == .custom ? socket.trimmed : nil
    }
    return input
  }
}

/// The three ways to sign in and what each needs.
struct SshSignInFields: View {
  let model: SshServersModel
  @Binding var signIn: SshSignIn
  /// Whether the ones kept already are offered, which a sign-in being edited does not need.
  var offersKept = true
  @State private var shown = false
  @State private var picking = false
  @State private var keyFailure: String?

  private var host: HostModel { model.host }

  var body: some View {
    let kept = offersKept ? model.snapshot.activeCredentials : []
    VStack(spacing: 0) {
      Segmented(selection: $signIn.kind, options: [.password, .key, .agent], large: true) { kind in
        switch kind {
        case .password: Text("Password")
        case .key: Text("Key")
        case .agent: Text("SSH agent")
        }
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 10)
      .disabled(signIn.kept != nil)
      .opacity(signIn.kept == nil ? 1 : 0.5)
      SetFieldCard {
        if signIn.kept == nil { fields }
        if !kept.isEmpty {
          SetMenu(
            Text("Saved sign-in"),
            value: kept.first { $0.id == signIn.kept }.map { Text(verbatim: $0.name) } ?? Text("None")
          ) {
            [.row(String(localized: "None"), on: signIn.kept == nil) { signIn.kept = nil }]
              + kept.map { item in
                .row(item.name, icon: item.icon, on: item.id == signIn.kept) { signIn.kept = item.id }
              }
          }
          .buttonStyle(.plain)
        }
      }
      .privacySensitive()
      SetNote(note)
    }
    .fileImporter(isPresented: $picking, allowedContentTypes: [.data, .plainText]) { result in
      switch result {
      case .failure(let error):
        keyFailure = error.localizedDescription
      case .success(let url):
        Task {
          do {
            let text = try await Task.detached(priority: .userInitiated) {
              let opened = url.startAccessingSecurityScopedResource()
              defer { if opened { url.stopAccessingSecurityScopedResource() } }
              return try PickedFileReader.readUTF8Text(at: url, maxBytes: PickedFileLimits.sshPrivateKeyBytes)
            }.value
            signIn.keyText = text
          } catch PickedTextFailure.tooLarge(let limit) {
            keyFailure = String(localized: "The file is larger than \(limit / 1024) KB.")
          } catch PickedTextFailure.notUTF8 {
            keyFailure = String(localized: "The file isn't text.")
          } catch {
            keyFailure = error.localizedDescription
          }
        }
      }
    }
    .failureAlert($keyFailure)
  }

  @ViewBuilder private var fields: some View {
    switch signIn.kind {
    case .password:
      SetField(
        name: Text("Password"), prompt: Text(verbatim: ""), text: $signIn.password, secret: !shown,
        keyboard: .asciiCapable
      ) { SecretEye(shown: $shown) }
    case .key:
      SetMenu(
        Text("Key is"), value: signIn.fromFile ? Text("A file on \(host.displayName)") : Text("Pasted here")
      ) {
        [
          .row(String(localized: "A file on \(host.displayName)"), icon: .computer, on: signIn.fromFile) {
            signIn.fromFile = true
          },
          .row(String(localized: "Pasted here"), icon: .copy, on: !signIn.fromFile) { signIn.fromFile = false },
          .row(String(localized: "A file on this \(UIDevice.current.model)…"), icon: .file) {
            signIn.fromFile = false
            picking = true
          },
        ]
      }
      .buttonStyle(.plain)
      if signIn.fromFile {
        SetField(Text("File"), prompt: Text(verbatim: "~/.ssh/id_ed25519"), text: $signIn.keyFile, mono: true)
      } else {
        TextField(
          "Private key", text: $signIn.keyText,
          prompt: Text(verbatim: "-----BEGIN OPENSSH PRIVATE KEY-----").foregroundStyle(Palette.faint), axis: .vertical
        )
        .font(Typography.mono(12.5, relativeTo: .footnote))
        .lineLimit(3...8)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      }
      SetField(
        name: Text("Passphrase"), prompt: Text("Optional"), text: $signIn.passphrase, secret: !shown,
        keyboard: .asciiCapable
      ) { SecretEye(shown: $shown) }
    case .agent:
      SetMenu(Text("Agent"), value: Text(verbatim: signIn.provider.title)) {
        [SshAgentProvider.system, .onePassword, .custom].map { one in
          .row(one.title, on: one == signIn.provider) { signIn.provider = one }
        }
      }
      .buttonStyle(.plain)
      if signIn.provider == .custom {
        SetField(Text("Socket"), prompt: Text(verbatim: "~/.ssh/agent.sock"), text: $signIn.socket, mono: true)
      }
    }
  }

  private var note: Text {
    if signIn.kept != nil { return Text("The same sign-in as the servers that use it already.") }
    switch signIn.kind {
    case .password,
      .key where !signIn.fromFile:
      return Text("Kept in \(host.displayName)'s keychain. Agents never see it.")
    case .key: return Text("The key stays where it is. Agents never see it.")
    case .agent: return Text("The agent on \(host.displayName) signs in; no key is stored.")
    }
  }
}

extension SshAgentProvider {
  var title: String {
    switch self {
    case .system: String(localized: "The system's")
    case .onePassword: "1Password"
    case .custom: String(localized: "Another socket")
    }
  }
}

extension SshCredentialMeta {
  var icon: ImageResource {
    switch authType {
    case .managedPassword: .lockPassword
    case .managedKey, .keyFile: .key
    case .sshAgent: .fingerprint
    }
  }

  /// "Key · id_ed25519", "Password", "1Password".
  var summary: String {
    switch authType {
    case .managedPassword: return String(localized: "Password")
    case .managedKey: return String(localized: "Key · \(name)")
    case .keyFile:
      let file = keyFilePath.map { ($0 as NSString).lastPathComponent } ?? name
      return String(localized: "Key · \(file)")
    case .sshAgent: return agentProvider == .onePassword ? "1Password" : String(localized: "SSH agent")
    }
  }
}

extension String {
  fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
