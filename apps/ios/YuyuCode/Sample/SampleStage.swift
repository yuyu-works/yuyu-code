import SwiftUI
import YuyuKit

/// Where the example closes to.
enum SampleExit {
  case welcome, addComputer, signIn
  /// A link another app opened, which the app itself answers.
  case link(URL)
}

extension AppRoute {
  enum SampleAnswer {
    case turnDown
    case leave(SampleExit)
  }

  /// What the example does in place of opening this page; nil for a page it shows. Any other page
  /// changes, connects or keeps something, or has nothing in the example.
  var sampleAnswer: SampleAnswer? {
    switch self {
    case .session, .hosts, .host, .hostProjects, .hostSessions, .project, .noProject, .archivedSessions, .usage,
      .planLimits, .overview, .inboxDetail, .search, .settings, .you(.servers), .you(.addCompanyServer):
      nil
    case .addComputer, .ownRelayDiscovery: .leave(.addComputer)
    case .you(.account): .leave(.signIn)
    default: .turnDown
    }
  }
}

extension AppModel {
  /// How far up the example's toast sits over a session, clear of its buttons and composer; nil
  /// where a toast sits as it always does.
  var sampleToastInset: CGFloat? {
    guard isSample else { return nil }
    if selection == nil {
      guard case .session = paths[.sessions]?.last else { return nil }
    }
    return sampleDockHeight + 12
  }
}

/// The example's pages under the line that says so, with nothing in them leaving the app.
struct SampleStage: View {
  let sample: AppModel

  var body: some View {
    VStack(spacing: 0) {
      SampleBar()
      MainView()
    }
    .environment(sample)
    .environment(
      \.openURL,
      OpenURLAction { _ in
        sample.turnDown()
        return .handled
      })
  }
}

/// The thin line over every page of the example, with the way out.
private struct SampleBar: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: 6) {
      Text("Example data", tableName: "Yuyu").foregroundStyle(Palette.ink2)
      Text(verbatim: "·").foregroundStyle(Palette.ink3).accessibilityHidden(true)
      Button {
        app.leaveSample?(.welcome)
      } label: {
        Text("Exit", tableName: "Yuyu")
          .fontWeight(.semibold)
          .foregroundStyle(Palette.primaryInk)
          .padding(.horizontal, 8)
          .frame(minHeight: 32)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.leading, -8)
      .accessibilityLabel(Text("Exit the example", tableName: "Yuyu"))
    }
    .font(.footnote)
    .lineLimit(1)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .frame(maxWidth: .infinity, minHeight: 32)
    .background(Palette.subtle.ignoresSafeArea(edges: .top))
    .overlay(alignment: .bottom) { Palette.line.frame(height: 0.5) }
  }
}
