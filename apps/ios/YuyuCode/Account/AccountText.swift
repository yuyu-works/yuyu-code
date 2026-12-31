import SwiftUI
import YuyuKit

extension SignInFailure {
  /// Why the sign-in did not finish, with what to do next.
  var notice: String {
    switch self {
    case .network: String(localized: "Couldn't reach Kettu. Check your connection and try again.")
    case .service, .serverError, .wrongServer:
      String(localized: "Kettu couldn't finish signing you in. Try again.")
    case .disabled: String(localized: "This account is disabled. Contact hello@kettu.sh.")
    case .deviceLimit:
      String(
        localized:
          "Your plan's devices are all signed in. Sign one out on kettu.sh, then sign in again."
      )
    case .local: String(localized: "The sign-in page couldn't open. Try again.")
    case .upgradeRequired:
      String(
        localized: "Update Yuyu Code before signing in to this company server.",
        table: "Yuyu")
    case .policyBlocked:
      String(
        localized: "Your company’s settings need an update before you can sign in.",
        table: "Yuyu")
    case .notAllowed:
      String(
        localized:
          "Your company account isn’t set up for Yuyu Code. Ask IT to give your account access, then try again.",
        table: "Yuyu")
    case .certificateChanged:
      String(
        localized: "This server’s certificate changed. Check the new fingerprint with IT before signing in.",
        table: "Yuyu")
    case .certificateUntrusted:
      String(
        localized: "This server’s certificate couldn’t be verified.",
        table: "Yuyu")
    case .providerFailed:
      String(
        localized:
          "Your company’s sign-in service couldn’t finish. Try again in a bit, or ask IT if it keeps happening.",
        table: "Yuyu")
    }
  }
}

extension View {
  /// Shows why signing in failed, with a link to manage devices when the plan limit is reached.
  func signInFailureAlert(
    _ failure: Binding<SignInFailure?>, devicesURL: URL?, onDismiss: (() -> Void)? = nil
  ) -> some View {
    alert(
      "Couldn't sign in",
      isPresented: Binding(
        get: { failure.wrappedValue != nil },
        set: { shown in
          if !shown, failure.wrappedValue != nil {
            failure.wrappedValue = nil
            onDismiss?()
          }
        }),
      presenting: failure.wrappedValue
    ) { shown in
      if shown == .deviceLimit, let devicesURL { Link("Manage devices on kettu.sh", destination: devicesURL) }
      Button("OK", role: .cancel) {}
    } message: { shown in
      Text(shown.notice)
    }
  }
}

extension SignedOutReason {
  /// Why the app is signed out although nobody signed it out here.
  var notice: String {
    let device = UIDevice.current.model
    return switch self {
    case .accountPage: String(localized: "This \(device) was signed out on the Kettu website.")
    case .admin: String(localized: "The Kettu support team ended the sign-in on this \(device).")
    case .disabled: String(localized: "This account is disabled. Contact hello@kettu.sh.")
    case .reused, .expired, .invalid, .noAccess: String(localized: "Your sign-in ended. Sign in again.")
    }
  }
}

extension RelayProblem {
  /// Why the relay did not reach a host, accounting for dual-relay hosts vs own-only hosts.
  func notice(ownRelay: String?, usesKettu: Bool = false) -> String {
    if self == .companyBlocked { return notice }
    if !usesKettu, let ownRelay {
      let name = OwnRelay.name(ownRelay)
      return self == .hostOffline
        ? String(localized: "This computer isn't connected to \(name)") : String(localized: "Can't reach \(name)")
    }
    return notice
  }

  /// Why the Kettu relay did not reach a host, with what to do next.
  var notice: String {
    switch self {
    case .companyBlocked: String(localized: "Your company hasn’t allowed this relay.")
    case .hostOffline: String(localized: "This computer isn't signed in to the relay")
    case .unreachable: String(localized: "Can't reach the relay")
    case .wrongAccount: String(localized: "Sign in with the Kettu account this computer uses")
    case .signedOut: String(localized: "Sign in to Kettu to reach this computer anywhere")
    }
  }
}

extension HostReach {
  /// Privacy-safe fallback label for a reach value when no `RelayRegionStatus` is in scope;
  /// uses the explicit `own` flag and never exposes raw official relay hostnames or IP addresses.
  var label: String? {
    switch self {
    case .direct(let address):
      return String(localized: "Direct · \(address.host)")
    case .relay(let origin, _, _, true):
      return String(localized: "Own relay · \(OwnRelay.name(origin))")
    case .relay(_, let region?, let regionNames, false):
      if RelayRegionStatus.isSafeRegionLabel(region) {
        let safeNames = regionNames.filter { RelayRegionStatus.isSafeRegionLabel($0.value) }
        let lang = ShownLanguage.code ?? Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first
        let localized = RelayRegions.localizedName(fallback: region, names: safeNames, language: lang)
        return String(localized: "Official relay · \(localized)")
      }
      return String(localized: "Official relay")
    case .relay(_, nil, _, false):
      return String(localized: "Official relay")
    case .missed:
      return nil
    }
  }
}

extension AccountClient {
  /// Which Kettu app it is: "Kettu for Mac", "Kettu daemon".
  var appName: String {
    switch kind {
    case .desktop:
      switch system {
      case .macOS: String(localized: "Kettu for Mac")
      case .windows: String(localized: "Kettu for Windows")
      default: String(localized: "Kettu for Linux")
      }
    case .daemon: String(localized: "Kettu daemon")
    case .ios: String(localized: "Kettu for iOS")
    case .android: String(localized: "Kettu for Android")
    case .harmonyos: String(localized: "Kettu for HarmonyOS")
    case .web: String(localized: "Kettu on the web")
    case nil: os
    }
  }

  /// The computer's system, from the release it named; nil for a phone or a browser.
  var system: HostSystem? {
    guard isComputer else { return nil }
    return HostSystem(os) ?? .linux
  }

  /// The client as a host's icon draws it.
  var hostInfo: HostInfo {
    HostInfo(id: id, name: name, kind: kind == .daemon ? .server : .desktop, system: system?.name)
  }

  /// When it last used the account: "Active now" within the service's five minutes, else how long ago.
  func activity(now: Date = .now) -> String? {
    guard let lastUsedAt else { return nil }
    if now.timeIntervalSince(lastUsedAt) < 5 * 60 { return String(localized: "Active now") }
    let ago = lastUsedAt.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated))
    return String(localized: "Active \(ago)")
  }
}
