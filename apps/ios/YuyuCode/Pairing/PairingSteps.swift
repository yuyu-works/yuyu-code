import AuthenticationServices
import SwiftUI
import YuyuKit

/// Waiting for the computer: the target while it connects, then the 6-digit code derived from the
/// IKpsk1 handshake, which the user compares with the computer's before agreeing there.
struct ConfirmOnComputerView: View {
  let model: PairingModel
  let cancel: () -> Void

  private var verificationCode: String? {
    if case .confirming(let code) = model.step { code } else { nil }
  }

  var body: some View {
    PairingPage(reach: .connecting, title: title, detail: detail) {
      if let verificationCode {
        PairCodeDigits(code: verificationCode, ground: PairingBlock.color)
        HStack(spacing: 8) {
          DotMatrix(size: 14, tint: Palette.ink3)
          Text("Waiting for you to agree on the computer", tableName: "Yuyu")
        }
        .font(.footnote)
        .foregroundStyle(Palette.ink3)
        .padding(.top, 16)
      } else if let preview = model.preview {
        PairingTarget(preview: preview)
      }
    } actions: {
      Button("Cancel", action: cancel).buttonStyle(.secondary(.large, fill: true))
    }
    .animation(.easeInOut(duration: 0.25), value: verificationCode)
  }

  private var title: Text {
    verificationCode == nil ? Text("Connecting…") : Text("Compare these 6 digits", tableName: "Yuyu")
  }

  private var detail: Text {
    verificationCode == nil
      ? Text(
        "Once connected, your computer asks whether to add this device.\nKeep the screen on: locking it cancels this pairing.",
        tableName: "Yuyu")
      : Text("If your computer shows the same digits, agree there.\nIf not, cancel.", tableName: "Yuyu")
  }
}

/// Why pairing did not finish, in place of the waiting page, and the next step: ask about the same
/// code again, scan a new one, or sign in for a code that reaches its computer only through the relay.
struct PairingFailureView: View {
  let model: PairingModel
  let error: PairingError
  let close: () -> Void
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @Environment(\.openURL) private var openURL

  private var device: String { UIDevice.current.model }

  var body: some View {
    PairingPage(reach: .cut, title: Text("Not paired", tableName: "Yuyu"), detail: reason) {
      if let preview = model.preview {
        PairingTarget(preview: preview)
        // iOS says nothing when it keeps the app off the local network, which looks the same.
        if error == .unreachable, case .addresses(let direct, _, _) = preview, !direct.isEmpty {
          Button {
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
          } label: {
            PairingNote(
              text: Text("If Local Network is off for Yuyu Code, turn it on in Settings.", tableName: "Yuyu")
                // color-role: a link to Settings, not the failure
                .foregroundStyle(Palette.primaryInk))
          }
        }
      }
    } actions: {
      actions
      Button("Close", action: close).buttonStyle(.secondary(.large, fill: true))
    }
  }

  /// What went wrong, and on the next line what to do about it.
  private var reason: Text {
    if error == .unreachable {
      if case .shortCode = model.preview {
        return Text(
          "Could not reach the account service, so no address was found.\nCheck your network, then try again.",
          tableName: "Yuyu")
      }
      return Text("Could not reach this computer.\nCheck that it is on, then try again.", tableName: "Yuyu")
    }
    return Text("\(title)\n\(detail)")
  }

  private var title: Text {
    switch error {
    case .storage: Text("The pairing could not be stored on this device.", tableName: "Yuyu")
    case .conflict: Text("Device conflict", tableName: "Yuyu")
    case .requestRevoked: Text("Request revoked", tableName: "Yuyu")
    case .updateRequired: Text("Update required", tableName: "Yuyu")
    case .authentication: Text("Sign-in required", tableName: "Yuyu")
    case .checkDevices: Text("Check devices", tableName: "Yuyu")
    case .companyBlocked, .unreachable: Text("Couldn't reach the computer")
    case .codeNotValid: Text("This code no longer works")
    case .closing(.rejected): Text("Your computer didn't add this \(device)")
    case .closing(.otherAccount): Text("This computer belongs to another Kettu account")
    case .closing(let reason): Text(reason.notice)
    case .dropped: Text("The connection dropped")
    case .signedOut: Text("Sign in to Kettu first")
    case .wrongAccount: Text("Sign in with your computer's Kettu account")
    case .deviceLimit: Text("Device limit reached")
    }
  }

  private var detail: Text {
    switch error {
    case .storage:
      if model.app.knownHosts.needsSpace {
        Text("Free up space on this device, then try again with a new pairing code.", tableName: "Yuyu")
      } else {
        Text(
          "The list of paired computers couldn't be read or updated. Check Computers, then try again.",
          tableName: "Yuyu")
      }
    case .conflict:
      Text(
        "Get a new pairing code from your computer to retry the same sign-in request.", tableName: "Yuyu")
    case .requestRevoked:
      Text(
        "Get a new pairing code from your computer. Check the computer and account before approving a new request.",
        tableName: "Yuyu")
    case .updateRequired: Text("Update the computer or account service to finish signing in.", tableName: "Yuyu")
    case .authentication: Text("Sign in again, then start a new pairing.", tableName: "Yuyu")
    case .checkDevices:
      Text(
        "Sign-in could not be confirmed. Check your computer and account devices before trying again.",
        tableName: "Yuyu")
    case .unreachable: Text(verbatim: "")
    case .codeNotValid:
      Text("Codes last 5 minutes and work for one device. Show a new one on the computer.")
    case .closing(.rejected):
      Text("Its owner tapped Don't add, or the request timed out after 2 minutes.")
    case .closing(.otherAccount):
      if let email = model.app.account.account?.profile.email {
        Text(
          "Sign in with that account to use it. This \(device) is signed in to \(Text(verbatim: email).fontWeight(.medium)); switching signs it out first."
        )
      } else {
        Text("Sign in with that account to use it.")
      }
    case .closing: Text("Open Add device on your computer for a new code, then scan it.")
    case .dropped: Text("It ended before your computer answered. Try again while Add device is still open.")
    case .signedOut:
      Text(
        "This code reaches your computer only through the Official relay. Sign in with the account your computer uses.")
    case .companyBlocked: Text("Your company hasn’t allowed this relay.")
    case .wrongAccount:
      Text("The relay connects this \(device) only while it is signed in to the same Kettu account as the computer.")
    case .deviceLimit(let devices, let maxDevices):
      if let devices, let maxDevices {
        Text(
          "Device limit reached (\(devices) of \(maxDevices) devices used). Remove an unused device to add this computer.",
          tableName: "Yuyu")
      } else {
        Text("Device limit reached. Remove an unused device to add this computer.", tableName: "Yuyu")
      }
    }
  }

  @ViewBuilder private var actions: some View {
    switch error {
    case .storage, .authentication, .updateRequired: EmptyView()
    case .unreachable, .dropped:
      Button(action: model.retry) { Text("Try again", tableName: "Yuyu") }
        .buttonStyle(.primary(.large, fill: true))
    case .signedOut:
      Button("Sign in to Kettu") { model.signIn(using: webAuthenticationSession) }
        .buttonStyle(.primary(.large, fill: true))
        .disabled(model.app.account.isSigningIn)
    case .closing(.otherAccount):
      Button("Sign in with that account") { model.signIn(using: webAuthenticationSession, switchAccount: true) }
        .buttonStyle(.primary(.large, fill: true))
        .disabled(model.app.account.isSigningIn)
    case .deviceLimit:
      Button("Manage devices on kettu.sh") { openURL(model.app.account.devicesURL) }
        .buttonStyle(.primary(.large, fill: true))
    case .companyBlocked, .conflict, .requestRevoked, .checkDevices, .codeNotValid, .closing, .wrongAccount:
      Button(action: model.scanAgain) { Text("Scan a new code", tableName: "Yuyu") }
        .buttonStyle(.primary(.large, fill: true))
    }
  }
}
