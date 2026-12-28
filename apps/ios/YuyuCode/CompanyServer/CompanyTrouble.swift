import SwiftUI
import UIKit
import YuyuKit

/// What keeps a company server from being used. Home, the servers page, the picker and You all say it from here.
enum CompanyTrouble: Equatable {
  /// Device management set something that cannot be read.
  case managedUnreadable
  /// Device management names a server that was not added yet.
  case notAdded
  /// The server used last could not be read back.
  case lost
  /// The certificate is not the trusted one; `previous` is nil for one that was never checked.
  case certificateChanged(previous: PinnedCertificate?, presented: X509CertificateInfo)
  /// iOS refuses the certificate until it is installed on this device.
  case certificateNotInstalled(X509CertificateInfo)
  case certificateRejected(CertificateRejectionReason, X509CertificateInfo?)
  /// Another server answers at the address.
  case replaced
  /// `minimum` is nil when the server only said that this version is too old.
  case updateRequired(minimum: String?)
  case missingFeature
  /// `code` is for IT, under Details.
  case settingsOutdated(code: String)
  case offline
  case unreachable
  case serverError
  case signIn(SignInFailure)
  case disabled
  case expired
  /// The server ended the sign-in to be safe, as after a connection that dropped while it was renewed.
  case signedOutForSafety
  /// The user ended it on another device.
  case signedOutElsewhere
  case signedOutByAdmin
  /// The company lets the account use the server no more.
  case noAccess
  /// The server cannot reach the company's sign-in service, which has to confirm the sign-in.
  case unconfirmed
  case signedOut
}

/// What a company server's page offers to do.
enum CompanyAction: Hashable {
  case retry, checkAgain, signIn, tryToSignIn, signInAgain, certificate, howToInstall, checkForUpdates, copyDetails,
    remove, add, chooseServer, personal, signOut
}

/// What a page says of a company server: its mark, a title, a line or two, and a small last line.
struct CompanyWords {
  var icon = ImageResource.alert
  var tone = Tone.bad
  let title: String
  var text: String?
  var note: String?
}

/// A line of ours, with the names in it set as Chinese sets them.
nonisolated func yuyuText(_ text: String.LocalizationValue) -> String {
  String(localized: text, table: "Yuyu").cjkSpaced
}

extension String {
  /// With a space where Chinese meets Latin letters or digits. A translation cannot have it around a name, since
  /// that depends on the name.
  nonisolated var cjkSpaced: String {
    replacingOccurrences(
      of: #"(?<=\p{Han})(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])(?=\p{Han})"#, with: " ", options: .regularExpression)
  }
}

extension CompanyTrouble {
  /// Why a request to the server failed.
  init(_ error: any Error) {
    switch error {
    case let error as InstanceCertificateChangedError:
      self = .certificateChanged(previous: error.previous, presented: error.presented)
    case let error as InstanceCertificateNotInstalledError: self = .certificateNotInstalled(error.certificate)
    case let error as InstanceCertificateRejectedError:
      self = .certificateRejected(error.reason, error.certificate)
    case let error as AccountNetworkError: self = error.code == .notConnectedToInternet ? .offline : .unreachable
    default: self = .serverError
    }
  }

  /// What a policy keeps the server from being used for, if anything; what the user can put right comes first.
  init?(_ policy: InstancePolicy) {
    var found: CompanyTrouble?
    for reason in policy.blockingReasons {
      switch reason {
      case .clientUpgradeRequired(_, let minimum):
        self = .updateRequired(minimum: minimum)
        return
      case .unsupportedCapabilities: found = .missingFeature
      case .policyExpired: found = found ?? .settingsOutdated(code: "policy_expired")
      case .missingAccountModule: found = found ?? .settingsOutdated(code: "missing_account_module")
      case .blockedByManagedPolicy: found = found ?? .settingsOutdated(code: "blocked_by_device_management")
      // Asking the server says which certificate it has now.
      case .certificateChanged: break
      }
    }
    guard let found else { return nil }
    self = found
  }

  /// Why a sign-in did not finish, where `policy` was in force.
  init(_ failure: SignInFailure, policy: InstancePolicy) {
    switch failure {
    case .disabled: self = .disabled
    case .upgradeRequired: self = CompanyTrouble(policy) ?? .updateRequired(minimum: nil)
    case .policyBlocked: self = CompanyTrouble(policy) ?? .settingsOutdated(code: "policy_blocked")
    case .network: self = .unreachable
    case .serverError: self = .serverError
    default: self = .signIn(failure)
    }
  }

  /// Why the server ended a sign-in.
  init(_ reason: SignedOutReason) {
    self =
      switch reason {
      case .accountPage: .signedOutElsewhere
      case .admin: .signedOutByAdmin
      case .disabled: .disabled
      case .reused: .signedOutForSafety
      case .noAccess: .noAccess
      case .expired, .invalid: .expired
      }
  }

  /// Why a sign-in that goes on gives no access for now.
  init(_ trouble: RenewalTrouble) {
    self =
      switch trouble {
      case .unreachable: .unreachable
      case .serverError: .serverError
      case .unconfirmed: .unconfirmed
      case .updateRequired(let minimum): .updateRequired(minimum: minimum)
      }
  }

  /// Whether it is about the certificate, which comes before anything else the server says.
  var isCertificate: Bool {
    switch self {
    case .certificateChanged, .certificateNotInstalled, .certificateRejected: true
    default: false
    }
  }

  var needsUpdate: Bool {
    switch self {
    case .updateRequired, .missingFeature: true
    default: false
    }
  }

  /// The certificate the server answered with, when that is the trouble.
  var certificate: X509CertificateInfo? {
    switch self {
    case .certificateChanged(_, let certificate), .certificateNotInstalled(let certificate): certificate
    case .certificateRejected(_, let certificate): certificate
    default: nil
    }
  }

  /// What the page offers, the way on first.
  var actions: [CompanyAction] {
    switch self {
    case .managedUnreadable: [.checkAgain]
    case .notAdded: [.add]
    case .lost: [.chooseServer]
    case .certificateChanged: [.certificate, .personal]
    case .certificateNotInstalled: [.howToInstall, .personal]
    case .certificateRejected(.expired, _), .certificateRejected(.notYetValid, _): [.retry, .copyDetails, .personal]
    case .certificateRejected: [.copyDetails, .personal]
    case .replaced: [.remove, .personal]
    case .updateRequired, .missingFeature: [.checkForUpdates, .personal]
    case .settingsOutdated: [.checkAgain, .personal]
    case .offline, .unreachable: [.retry, .personal]
    case .signIn(.certificateChanged), .signIn(.certificateUntrusted): [.certificate, .personal]
    case .signIn: [.tryToSignIn, .personal]
    case .disabled: [.personal, .signOut]
    case .noAccess: [.personal, .signInAgain]
    // The browser helps where the company changed its sign-in service, or something in between refuses the renewal.
    case .unconfirmed, .serverError: [.retry, .signInAgain, .personal]
    case .expired, .signedOutForSafety, .signedOutElsewhere, .signedOutByAdmin, .signedOut: [.signIn, .personal]
    }
  }

  // MARK: Words

  /// What a page says of it. `lastSeen` is when the server last answered.
  func words(server: String, host: String, lastSeen: Date? = nil) -> CompanyWords {
    switch self {
    case .managedUnreadable:
      CompanyWords(
        title: yuyuText("Can’t read your company’s settings for this device"),
        text: yuyuText("To stay safe, nothing connects for now. Ask IT to check how this device is managed."))
    case .notAdded:
      CompanyWords(
        icon: .serverStack, tone: .neutral, title: yuyuText("Connect to your company server"),
        text: yuyuText("Your company filled this in for you."))
    case .lost:
      CompanyWords(
        title: yuyuText("Can’t find the server you last used"),
        text: yuyuText("Choose a server again. Nothing connects until you do."))
    case .certificateChanged(previous: .none, presented: _):
      CompanyWords(
        icon: .shield, tone: .warn, title: yuyuText("Check \(server)’s certificate"), text: Self.unknownCertificate)
    case .certificateChanged:
      CompanyWords(
        title: yuyuText("\(server)’s certificate changed"),
        text: yuyuText(
          "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing."
        ))
    case .certificateNotInstalled:
      CompanyWords(
        icon: .shield, tone: .warn,
        title: yuyuText("This \(UIDevice.current.model) doesn’t know your company’s certificate yet"),
        text: yuyuText("Install your company’s certificate to connect. You only do this once."))
    case .certificateRejected(let reason, _): reason.words(server: server, host: host)
    case .replaced:
      CompanyWords(
        title: yuyuText("\(host) is now a different server"),
        text: yuyuText(
          "It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again."
        ))
    case .updateRequired(let minimum):
      CompanyWords(
        tone: .warn, title: yuyuText("Update Yuyu Code first"),
        text: minimum.map {
          yuyuText(
            "\(server) needs version \($0) or later. This device has \(AboutView.version). Your own computers and sessions aren’t affected."
          )
        } ?? yuyuText("Update Yuyu Code, then try again."))
    case .missingFeature:
      CompanyWords(
        tone: .warn, title: yuyuText("This version is missing a safety feature your company requires"),
        text: yuyuText("Update Yuyu Code, then try again."))
    case .settingsOutdated:
      CompanyWords(
        tone: .warn, title: yuyuText("\(server)’s settings need an update"),
        text: yuyuText(
          "To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it."))
    case .offline:
      CompanyWords(
        icon: .wifiOff, title: yuyuText("This device is offline"),
        text: yuyuText("It reconnects to \(server) once you’re back online."))
    case .unreachable:
      CompanyWords(
        title: yuyuText("Can’t connect to \(server)"),
        text: lastSeen.map {
          yuyuText(
            "Last connected \(Self.ago($0)). Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile."
          )
        }
          ?? yuyuText(
            "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile."
          ),
        note: yuyuText("Keeps trying on its own."))
    case .serverError:
      CompanyWords(
        title: yuyuText("Something went wrong on \(server)"),
        text: yuyuText("It’s not on your side. Try again in a bit, and tell IT if it keeps happening."))
    case .signIn(.notAllowed):
      CompanyWords(
        title: yuyuText("Your company account isn’t set up for Yuyu Code"),
        text: yuyuText("Ask IT to give your account access, then try again."))
    case .signIn(.providerFailed):
      CompanyWords(
        title: yuyuText("Sign-in didn’t finish"),
        text: yuyuText(
          "Your company’s sign-in service couldn’t finish. Try again in a bit, or ask IT if it keeps happening."))
    case .signIn(.local):
      CompanyWords(
        title: yuyuText("Sign-in didn’t finish"), text: yuyuText("The sign-in page couldn’t open. Try again."))
    case .signIn(.wrongServer):
      CompanyWords(title: yuyuText("Couldn’t sign in"), text: yuyuText("company.signIn.tryAgain"))
    case .signIn(.certificateChanged), .signIn(.certificateUntrusted):
      CompanyWords(
        title: yuyuText("Sign-in didn’t finish"),
        text: yuyuText("Check \(server)’s certificate first, then sign in."))
    case .signIn:
      CompanyWords(
        title: yuyuText("Sign-in didn’t finish"),
        text: yuyuText("\(server) didn’t accept this sign-in. Try again, and ask IT if it keeps happening."))
    case .disabled:
      CompanyWords(
        title: yuyuText("Your \(server) account is turned off"),
        text: yuyuText("Ask your company’s IT. Your own computers and sessions aren’t affected."))
    case .expired:
      CompanyWords(
        icon: .shieldCheck, tone: .warn, title: yuyuText("Your \(server) sign-in expired"),
        text: yuyuText(
          "Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser."))
    case .signedOutForSafety:
      CompanyWords(
        icon: .shieldCheck, tone: .warn, title: yuyuText("This device was signed out of \(server) to stay safe"),
        text: yuyuText(
          "This usually means the connection dropped at a bad moment. Sign in to pick up where you left off, and tell IT if it keeps happening."
        ))
    case .signedOutElsewhere:
      CompanyWords(
        icon: .shieldCheck, tone: .warn, title: yuyuText("This device was signed out of \(server)"),
        text: yuyuText(
          "It was done from another of your devices. Sign in to keep using it. If that wasn’t you, tell your company’s IT."
        ))
    case .signedOutByAdmin:
      CompanyWords(
        icon: .shieldCheck, tone: .warn, title: yuyuText("An admin signed you out of \(server)"),
        text: yuyuText("Sign in to keep using it. Ask your company’s IT if you’re not sure why."))
    case .noAccess:
      CompanyWords(
        title: yuyuText("Your company account can’t use \(server) anymore"),
        text: yuyuText(
          "Your team or access may have changed. Ask your company’s IT. Your own computers and sessions aren’t affected."
        ))
    case .unconfirmed:
      CompanyWords(
        tone: .warn, title: yuyuText("Can’t confirm your sign-in right now"),
        text: yuyuText(
          "\(server) can’t reach your company’s sign-in service. It keeps trying on its own, so you don’t need to sign in again."
        ))
    case .signedOut:
      CompanyWords(
        icon: .shieldCheck, tone: .neutral, title: yuyuText("Sign in to \(server)"),
        text: yuyuText("Use your company account, in your browser."))
    }
  }

  /// The line under the server's name in a list.
  func status(lastSeen: Date?) -> String {
    switch self {
    case .managedUnreadable, .settingsOutdated: yuyuText("Company settings need an update")
    case .notAdded, .lost, .signedOut: yuyuText("Company server · Not signed in")
    case .certificateChanged, .signIn(.certificateChanged), .signIn(.certificateUntrusted):
      yuyuText("Certificate changed · Check again")
    case .certificateNotInstalled: yuyuText("Company certificate not installed")
    case .certificateRejected: yuyuText("Certificate problem")
    case .replaced: yuyuText("Now a different server")
    case .updateRequired, .missingFeature: yuyuText("company.status.update")
    case .offline: yuyuText("This device is offline")
    case .unreachable:
      lastSeen.map { yuyuText("Can’t connect · \(Self.ago($0))") } ?? yuyuText("Can’t connect")
    case .serverError: yuyuText("Server problem")
    case .signIn(.notAllowed): yuyuText("Not set up for Yuyu Code")
    case .signIn: yuyuText("Sign-in didn’t finish")
    case .disabled: yuyuText("Account turned off")
    case .expired, .signedOutForSafety, .signedOutElsewhere, .signedOutByAdmin:
      yuyuText("company.status.signInAgain")
    case .noAccess: yuyuText("No access")
    case .unconfirmed: yuyuText("Can’t confirm sign-in")
    }
  }

  static var unknownCertificate: String {
    yuyuText(
      "This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server."
    )
  }

  private static func ago(_ date: Date) -> String {
    guard Date.now.timeIntervalSince(date) >= 60 else { return yuyuText("just now") }
    return date.formatted(.relative(presentation: .numeric, unitsStyle: .wide)).cjkSpaced
  }
}

extension CertificateRejectionReason {
  /// Why the certificate cannot be used, whatever the user confirms. `server` is its host while it is being added.
  func words(server: String, host: String) -> CompanyWords {
    switch self {
    case .hostnameMismatch(_, let names) where !names.isEmpty:
      CompanyWords(
        title: yuyuText("This certificate isn’t for this address"),
        text: yuyuText(
          "It’s issued to \(names[0]), but you’re connecting to \(host). This may be the wrong server, so Yuyu Code stopped and sent nothing."
        ))
    case .hostnameMismatch, .originHostMismatch:
      CompanyWords(
        title: yuyuText("This certificate isn’t for this address"),
        text: yuyuText("This may be the wrong server, so Yuyu Code stopped and sent nothing."))
    case .expired(let date):
      CompanyWords(
        title: yuyuText("\(server)’s certificate has expired"),
        text: yuyuText(
          "It expired on \(date.companyDay). Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing."))
    case .notYetValid:
      CompanyWords(
        title: yuyuText("\(server)’s certificate isn’t valid yet"),
        text: yuyuText("This device’s clock may be wrong. Check the date and time, then try again."))
    case .unreadableValidity, .unreadableCertificate:
      CompanyWords(
        title: yuyuText("Couldn’t read this certificate"),
        text: yuyuText("Yuyu Code couldn’t read the server’s certificate and stopped before sending anything."))
    case .managedCertificateMismatch:
      CompanyWords(
        title: yuyuText("This certificate doesn’t match your company’s settings"),
        text: yuyuText(
          "Your company allows only one certificate on this device. Yuyu Code stopped and sent nothing. Ask IT for help."
        ))
    }
  }
}

extension Date {
  /// A day of a certificate, "Jun 18, 2027", which no line breaks in.
  var companyDay: String {
    formatted(date: .abbreviated, time: .omitted).cjkSpaced.replacingOccurrences(of: " ", with: "\u{A0}")
  }
}
