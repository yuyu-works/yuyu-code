import SwiftUI
import YuyuKit

/// About: the fox, Kettu for iPhone with its version and build, the ICP filing, the website, the source
/// on GitHub with Star, privacy, acknowledgements, and a copyable non-sensitive diagnostics block.
struct AboutView: View {
  @Environment(AppModel.self) private var app
  @AppStorage("appearance") private var appearance = Appearance.system
  @State private var copiedDiagnostics = false

  static let sourceURL = URL(string: YuyuBrand.repositoryURL)!

  static var version: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "" }
  static var build: String { Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "" }

  /// "0.4.0 (52)": the version and its build.
  static var versionAndBuild: String { build.isEmpty ? version : "\(version) (\(build))" }

  var body: some View {
    Form {
      Section {
        YouHead(
          name: Text("Kettu for \(UIDevice.current.model)"), line: Text("Version \(Self.versionAndBuild)")
        ) { FoxMark(size: 96) }
        .formBareRow()
        // Shown to everyone: on a company server too, where the public links below are not.
        if let filing = ICPFiling(number: YuyuBrand.icpNumber) {
          Link(destination: ICPFiling.registry) {
            VStack(spacing: 2) {
              Text("ICP filing number \(filing.number)", tableName: "Yuyu")
              HStack(spacing: 5) {
                Text("MIIT filing system \(ICPFiling.registryHost)", tableName: "Yuyu")
                Image(icon: .external).font(Typography.icon(13))
              }
            }
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .multilineTextAlignment(.center)
            .padding(.bottom, 14)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .formBareRow()
        }
      }

      Section {
        if app.instancePolicy.allowsPublicLinks {
          Link(destination: app.account.websiteURL) {
            SetRow(Text("Website"), lead: .icon(.globe)) { out(Text(verbatim: YuyuBrand.host)) }
          }
          SetRow(
            Text(verbatim: "GitHub"), note: Text(verbatim: YuyuBrand.repository), lead: .icon(.github)
          ) {
            HStack(spacing: 10) {
              StarButton(small: true)
              Link(destination: Self.sourceURL) {
                Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.faint)
                  .frame(width: 44, height: 44).contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .padding(-10)
              .accessibilityLabel("Open the repository")
            }
          }
          Link(destination: app.account.privacyURL) {
            SetRow(Text("Privacy"), lead: .icon(.shield)) { out(nil) }
          }
        }
        SetLink(.you(.acknowledgements)) {
          SetRow(Text("Acknowledgements"), lead: .icon(.doc)) {}
        }
      } footer: {
        if app.instancePolicy.allowsPublicLinks {
          FormFootnoteMark {
            app.star.viaText(app)
          }
        }
      }

      Section {
        VStack(alignment: .leading, spacing: 8) {
          Text(verbatim: diagnosticsText)
            .font(Typography.mono(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
          HStack {
            Spacer()
            Button {
              UIPasteboard.general.string = diagnosticsText
              copiedDiagnostics = true
              Task {
                try? await Task.sleep(for: .seconds(2))
                copiedDiagnostics = false
              }
            } label: {
              HStack(spacing: 5) {
                Image(icon: copiedDiagnostics ? .check : .copy).font(Typography.icon(13))
                Text(copiedDiagnostics ? "Copied" : "Copy")
              }
            }
            .buttonStyle(.secondary(.small))
          }
        }
        .padding(.vertical, 2)
      } header: {
        Text("Diagnostics")
      } footer: {
        FormFootnoteMark {
          Text("App, device and connection summary for bug reports. Contains no keys, tokens or session content.")
        }
      }
    }
    .formPage(Text("About Kettu"))
    .task(id: app.hosts.filter(\.state.isConnected).map(\.id)) { await app.star.refresh(app) }
  }

  /// Where a row leaves the app to.
  private func out(_ place: Text?) -> some View {
    HStack(spacing: 6) {
      place
      Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.faint)
    }
  }

  private var diagnosticsText: String {
    let onlineCount = app.hosts.count { $0.state.isConnected }
    let accountStatus = app.account.isSignedIn ? String(localized: "Signed in") : String(localized: "Signed out")
    let modeLabel =
      ThemeStore.shared.pinnedMode.map {
        $0 == .dark ? String(localized: "Dark") : String(localized: "Light")
      } ?? appearance.name
    let themeLine = "\(ThemeStore.shared.activeThemeName), \(modeLabel)"
    let lines = [
      "App         \(YuyuBrand.name) \(Self.versionAndBuild)",
      "System      \(UIDevice.current.canonicalPlatform)",
      "Device      \(UIDevice.current.model)",
      "Appearance  \(themeLine)",
      "Computers   \(onlineCount) online / \(app.hosts.count) paired",
      "Account     \(accountStatus)",
    ]
    return lines.joined(separator: "\n")
  }
}

/// What the app is built with and under which licenses, the Kettu the computers run, and the
/// agents' trademarks.
struct AcknowledgementsView: View {
  @State private var showingNotices = false
  @Environment(AppModel.self) private var app

  var body: some View {
    Form {
      Section {
        // Our license, with the notice of what we modified and since when (AGPL section 5).
        license(YuyuBrand.shownName, "AGPL-3.0", "\(YuyuBrand.repositoryURL)/blob/main/LICENSE-EXCEPTION")
        license("SwiftTerm", "MIT", "https://github.com/migueldeicaza/SwiftTerm")
        license("SwiftTreeSitter", "BSD-3-Clause", "https://github.com/ChimeHQ/SwiftTreeSitter")
        license("tree-sitter grammars", "MIT", "https://github.com/tree-sitter")
        license("libdatachannel", "MPL-2.0", "https://github.com/paullouisageneau/libdatachannel")
        license("OpenSSL", "Apache-2.0", "https://github.com/openssl/openssl")
        license("JetBrains Mono", "OFL-1.1", "https://github.com/JetBrains/JetBrainsMono")
        license("Outfit", "OFL-1.1", "https://github.com/Outfitio/Outfit-Fonts")
        license("Frost UI Serif", "OFL-1.1", "https://github.com/adobe-fonts/source-serif")
        license("Lobe Icons", "MIT", "https://github.com/lobehub/lobe-icons")
        license("Simple Icons", "CC0-1.0", "https://simpleicons.org")
        SetRow(Text("Agent marks"), value: Text("Their owners'"))
        if let url = Bundle.main.url(forResource: "THIRD_PARTY_NOTICES", withExtension: "txt") {
          SetAction {
            showingNotices = true
          } row: {
            SetRow(Text("Third-party notices", tableName: "Yuyu")) {}
          }
          .sheet(isPresented: $showingNotices) {
            QuickLookPreview(url: url)
          }
        }
      } header: {
        Text("Licenses")
      } footer: {
        FormFootnoteMark {
          if let runs = hostVersions { Text("Your computers run Kettu \(runs).") }
          Text("The agents' names and marks are trademarks of their owners.")
          Text(verbatim: "© 2026 \(YuyuBrand.shownName)")
        }
      }
    }
    .formPage(Text("Acknowledgements"))
  }

  /// The versions of Kettu the paired computers run, newest first: "0.2.1 and 0.2.0".
  private var hostVersions: String? {
    let versions = Set(app.hosts.compactMap(\.info.version)).sorted {
      $0.compare($1, options: .numeric) == .orderedDescending
    }
    return versions.isEmpty ? nil : versions.formatted(.list(type: .and))
  }

  @ViewBuilder private func license(_ name: String, _ kind: String, _ link: String) -> some View {
    if let url = URL(string: link) {
      Link(destination: url) {
        SetRow(Text(verbatim: name)) {
          HStack(spacing: 6) {
            Text(verbatim: kind)
            Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.faint)
          }
        }
      }
    }
  }
}
