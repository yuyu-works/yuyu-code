import SwiftUI
import YuyuKit

/// Help and feedback: the questions asked most, the documentation, what is new in this app, reporting a
/// problem and starring Kettu.
struct HelpView: View {
  private struct FaqItem: Identifiable {
    let id: Int
    let question: LocalizedStringResource
    let answer: LocalizedStringResource
  }

  private static let faqs: [FaqItem] = [
    FaqItem(
      id: 0,
      question: "How does this iPhone connect to my computer?",
      answer:
        "Over your local network when you're on the same Wi-Fi or VPN, and automatically over an end-to-end encrypted relay when you're away. Sessions, code and keys never leave your devices readable."
    ),
    FaqItem(
      id: 1,
      question: "Why is a computer showing as offline?",
      answer:
        "Kettu needs to stay running on the computer (as the desktop app or background daemon), and the computer needs to stay awake. Turn on Prevent idle sleep under the computer's Remote access settings to keep it reachable."
    ),
    FaqItem(
      id: 2,
      question: "Do I need a Kettu account to use Kettu on iPhone?",
      answer:
        "No. You can pair directly on your local network or through your own self-hosted relay without signing in. A Kettu account adds the official relay, push notifications and E2EE Cloud sync."
    ),
    FaqItem(
      id: 3,
      question: "Why didn't I get a push notification when an agent stopped?",
      answer:
        "Check that iOS notifications are allowed in You › Notifications, that the computer is signed in to your Kettu account, and whether Only while I'm away is hiding alerts while you're active at the computer."
    ),
    FaqItem(
      id: 4,
      question: "Can I add a headless Linux server or SSH host?",
      answer:
        "Yes. Tap Add a computer under Computers and choose Over SSH or install the Kettu daemon on your server, then pair using its QR code or 8-character short code."
    ),
  ]

  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL
  @State private var expandedFaq: Set<Int> = [0]

  var body: some View {
    let phase = app.star.phase(app)
    Form {
      Section {
        ForEach(Self.faqs) { item in
          let isOpen = expandedFaq.contains(item.id)
          Button {
            withAnimation(.snappy(duration: 0.22)) {
              if isOpen { expandedFaq.remove(item.id) } else { expandedFaq.insert(item.id) }
            }
          } label: {
            VStack(alignment: .leading, spacing: 6) {
              HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(item.question.shown)
                  .font(Typography.body)
                  .foregroundStyle(Palette.ink)
                  .multilineTextAlignment(.leading)
                  .frame(maxWidth: .infinity, alignment: .leading)
                Image(icon: isOpen ? .chevronUp : .chevronDown)
                  .font(Typography.icon(13, .semibold))
                  .foregroundStyle(Palette.faint)
              }
              if isOpen {
                Text(item.answer.shown)
                  .font(Typography.scaled(14, relativeTo: .subheadline))
                  .foregroundStyle(Palette.ink2)
                  .lineSpacing(2)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      } header: {
        Text("Common questions")
      }

      Section {
        if app.instancePolicy.allowsPublicLinks {
          Link(destination: app.account.docsURL) {
            SetRow(Text("Docs"), lead: .icon(.book)) { out(Text(verbatim: YuyuBrand.host)) }
          }
        }
        SetLink(.you(.whatsNew)) {
          SetRow(Text("What's new"), lead: .icon(.sparkles), value: Text(verbatim: AboutView.version))
        }
        SetLink(.phoneReport(noticeID: nil)) {
          SetRow(
            Text("Report a problem"), note: Text("Logs, crash reports or a computer's diagnostics"),
            lead: .icon(.bug)
          ) {}
        }
        if app.instancePolicy.allowsPublicLinks {
          SetAction(chevron: false) {
            Task { await app.star.star(app) { openURL($0) } }
          } row: {
            SetRow(Text("Star Kettu on GitHub"), lead: .view(StarGlyph(on: phase == .starred, size: 19))) {
              switch phase {
              case .idle:
                if app.star.via(app) == nil {
                  out(Text(verbatim: YuyuBrand.repository))
                } else {
                  Text(verbatim: YuyuBrand.repository)
                }
              case .starring: ProgressView().controlSize(.small)
              case .starred: Text("Starred")
              }
            }
          }
          .disabled(phase != .idle)
        }
      } footer: {
        if app.instancePolicy.allowsPublicLinks {
          FormFootnoteMark {
            Text(
              "Reports go to the Kettu team with your Kettu account, after you see what is in them. \(app.star.viaText(app))"
            )
          }
        }
      }
    }
    .formPage(Text("Help and feedback"))
    .task(id: app.hosts.filter(\.state.isConnected).map(\.id)) { await app.star.refresh(app) }
  }

  /// Where a row leaves the app to.
  private func out(_ place: Text) -> some View {
    HStack(spacing: 6) {
      place
      Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.faint)
    }
  }
}

/// This app's release notes, one group per build, newest first and bundled with it; every
/// release on the website at the bottom.
struct WhatsNewView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    Form {
      ForEach(AppRelease.all, id: \.versionAndBuild) { release in
        Section {
          VStack(alignment: .leading, spacing: 7) {
            ForEach(Array(release.notes.enumerated()), id: \.offset) { _, note in
              HStack(alignment: .firstTextBaseline, spacing: 9) {
                Circle().fill(Palette.faint).frame(width: 4, height: 4).alignmentGuide(.firstTextBaseline) {
                  $0.height + 3
                }
                Text(verbatim: note).fixedSize(horizontal: false, vertical: true)
              }
            }
          }
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .lineSpacing(2)
          .formRowInsets(EdgeInsets(top: 11, leading: 14, bottom: 12, trailing: 14))
        } header: {
          Text(verbatim: release.versionAndBuild)
          Spacer(minLength: 8)
          Group {
            if release.version == AboutView.version && release.build == AboutView.build {
              Text("\(release.date.formatted(.dateTime.month(.abbreviated).day())) · this version")
            } else {
              Text(release.date.formatted(.dateTime.month(.abbreviated).day()))
            }
          }
          .fontWeight(.regular)
        }
      }
      if app.instancePolicy.allowsPublicLinks {
        Section {
          Link(destination: app.account.changelogURL) {
            SetRow(Text("Every release"), lead: .icon(.list)) {
              HStack(spacing: 6) {
                Text(verbatim: YuyuBrand.host)
                Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.faint)
              }
            }
          }
        }
      }
    }
    .formPage(Text("What's new"))
  }
}
