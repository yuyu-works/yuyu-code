import SwiftUI
import YuyuKit

/// Face ID: requiring it to open Kettu and how long Kettu may be away before it asks again, then
/// the answers inside Kettu that ask for it too.
struct LockView: View {
  @Environment(AppModel.self) private var app: AppModel?
  @AppStorage(AppLock.unlockKey) private var openKettu = false
  @AppStorage(AppLock.delayKey) private var delay = 0
  @AppStorage(AppLock.allowKey) private var beforeAllowing = false
  @AppStorage(AppLock.fullAccessKey) private var beforeFullAccess = false
  /// Face ID or the passcode is being asked for before one of the settings turns off.
  @State private var verifying = false

  var body: some View {
    Form {
      Section {
        protectedToggle($openKettu, turnOffReason: String(localized: "Turn off app lock", table: "Yuyu")) {
          Label(AppLock.requireToOpenTitle, image: AppLock.biometryIcon)
        }
      } footer: {
        FormFootnoteMark {
          Text(
            "While locked, Kettu hides your sessions, replies and artifacts, in the App Switcher too. Notifications still arrive and follow Show details on the Lock Screen. Sessions keep running on your computers."
          )
        }
      }

      if openKettu {
        Section {
          ForEach(AppLock.delays, id: \.self) { seconds in
            ChoiceRow(title: name(seconds), on: delay == seconds) { delay = seconds }
          }
        } header: {
          Text("Lock after")
        } footer: {
          FormFootnoteMark {
            Text("How long Kettu may be out of sight before it asks again.")
          }
        }
      }

      Section {
        protectedToggle(
          $beforeAllowing, turnOffReason: String(localized: "Turn off request verification", table: "Yuyu")
        ) {
          Label("Require it to allow a request", image: .shieldCheck)
        }
        protectedToggle(
          $beforeFullAccess, turnOffReason: String(localized: "Turn off Full access verification", table: "Yuyu")
        ) {
          Label("Require it to choose Full access", image: .shield)
        }
      } footer: {
        FormFootnoteMark {
          Text(AppLock.allowRequestsFooter)
        }
      }

      Section {
        LabeledContent {
          Pill("Always on", tone: .ok)
        } label: {
          TwoLineLabel(
            title: Text("Terminal lock"),
            note: Text("Locks after 5 minutes away from a terminal"),
            icon: .terminal)
        }
      } footer: {
        FormFootnoteMark {
          Text(AppLock.terminalLockFooter)
        }
      }
    }
    .formPage(Text(AppLock.biometryTitle))
    .yuyuProtectedSurface()
    .animation(.easeInOut(duration: 0.25), value: openKettu)
    .onChange(of: openKettu) { _, enabled in app?.lock.setEnabled(enabled) }
  }

  /// A toggle that turns its setting on at once, and off only after Face ID or the passcode.
  /// Declining leaves it on.
  private func protectedToggle(
    _ setting: Binding<Bool>, turnOffReason: String, @ViewBuilder label: () -> some View
  ) -> some View {
    let isOn = Binding(
      get: { setting.wrappedValue },
      set: { requested in
        guard requested != setting.wrappedValue, !verifying else { return }
        if requested {
          setting.wrappedValue = true
          return
        }
        verifying = true
        Task { @MainActor in
          defer { verifying = false }
          setting.wrappedValue = await AppLockState.resolveProtectedToggleChange(
            current: setting.wrappedValue,
            requested: false,
            authenticate: { await AppLock.mayTurnOff(reason: turnOffReason) }
          )
        }
      }
    )
    return Toggle(isOn: isOn, label: label).disabled(verifying)
  }

  private func name(_ seconds: Int) -> Text {
    switch seconds {
    case 0: Text("Immediately")
    case 60: Text("1 minute")
    default: Text("\(seconds / 60) minutes")
    }
  }
}
