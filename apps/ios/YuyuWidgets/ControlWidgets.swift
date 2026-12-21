import AppIntents
import YuyuKit
import SwiftUI
import WidgetKit

/// Control Center control (2x1 or 1x1) showing how many agent requests currently wait for you
/// from the App Group snapshot, opening the top waiting request or Home in Kettu.
@available(iOS 18.0, *)
struct RequestsControlWidget: ControlWidget {
  static let kind = "sh.kettu.ios.control.requests"

  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: Self.kind, provider: RequestsControlProvider()) { value in
      let _ = ShownLanguage.syncFromAppGroup()
      ControlWidgetButton(String(localized: "Requests"), action: OpenWaitingRequestsControlIntent()) { _ in
        Label {
          Text(verbatim: value.subtitle)
        } icon: {
          Image(icon: .hand)
        }
      }
      .tint(Palette.fox)
    }
    .displayName("Requests")
    .description("See how many agent requests need you and open them in Kettu.")
  }
}

/// Control Center control (1x1 or 2x1) that opens Kettu directly to New session.
@available(iOS 18.0, *)
struct NewSessionControlWidget: ControlWidget {
  static let kind = "sh.kettu.ios.control.new-session"

  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: Self.kind) {
      let _ = ShownLanguage.syncFromAppGroup()
      ControlWidgetButton(action: OpenNewSessionControlIntent()) {
        Label {
          Text(verbatim: String(localized: "New session"))
        } icon: {
          Image(icon: .plus)
        }
      }
      .tint(Palette.fox)
    }
    .displayName("New session")
    .description("Start a new agent session in Kettu.")
  }
}

@available(iOS 18.0, *)
nonisolated struct RequestsControlValue: Sendable {
  let needs: Int

  var subtitle: String {
    switch needs {
    case 0: String(localized: "All clear")
    case 1: String(localized: "1 needs you")
    default: String(localized: "\(needs) need you")
    }
  }
}

@available(iOS 18.0, *)
nonisolated struct RequestsControlProvider: ControlValueProvider {
  var previewValue: RequestsControlValue {
    ShownLanguage.syncFromAppGroup()
    return RequestsControlValue(needs: 3)
  }

  func currentValue() async throws -> RequestsControlValue {
    ShownLanguage.syncFromAppGroup()
    let snapshot = AppGroup.container.flatMap { AppGroupFile.sessions(in: $0).read() } ?? SessionsSnapshot()
    return RequestsControlValue(needs: snapshot.needs)
  }
}

/// Opens the highest-priority waiting request (or Home if none wait) from Control Center.
@available(iOS 18.0, *)
struct OpenWaitingRequestsControlIntent: AppIntent {
  static let title: LocalizedStringResource = "Open waiting requests"
  static let description = IntentDescription("Opens Kettu to the requests waiting for you.")
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult & OpensIntent {
    let snapshot = AppGroup.container.flatMap { AppGroupFile.sessions(in: $0).read() } ?? SessionsSnapshot()
    let url = snapshot.rows.first(where: \.waits)?.url ?? URL(string: "\(YuyuBrand.urlScheme)://home")!
    return .result(opensIntent: OpenURLIntent(url))
  }
}

/// Opens Kettu directly to the New session screen from Control Center.
@available(iOS 18.0, *)
struct OpenNewSessionControlIntent: AppIntent {
  static let title: LocalizedStringResource = "New session"
  static let description = IntentDescription("Opens Kettu to start a new agent session.")
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult & OpensIntent {
    return .result(opensIntent: OpenURLIntent(SessionsSnapshot.newSessionURL))
  }
}
