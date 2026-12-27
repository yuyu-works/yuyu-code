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
        protectedToggle(
          Text(AppLock.requireToOpenTitle),
          lead: .icon(AppLock.biometryIcon),
          on: Binding(
            get: { openKettu },
            set: { enabled in
              if enabled { AppLock.publishShareLock(true) }
              openKettu = enabled
              if !enabled { AppLock.publishShareLock(false) }
            }),
          turnOffReason: String(localized: "Turn off app lock", table: "Yuyu")
        )
      } footer: {
        FormFootnoteMark {
          Text(
            "While locked, Kettu hides your sessions, replies and artifacts, in the App Switcher too. Notifications still arrive and follow Show what it says. Sessions keep running on your computers."
          )
        }
      }

      if openKettu {
        Section {
          ForEach(AppLock.delays, id: \.self) { seconds in
            let on = delay == seconds
            SetAction(chevron: false) {
              selectDelay(seconds)
            } row: {
              SetRow(name(seconds)) {
                if on {
                  Image(icon: .check).font(Typography.icon(17, .semibold)).foregroundStyle(Palette.control)
                }
              }
            }
            .disabled(verifying)
            .accessibilityAddTraits(on ? .isSelected : [])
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
          Text("Require it to allow a request"),
          lead: .icon(.shieldCheck),
          on: $beforeAllowing,
          turnOffReason: String(localized: "Turn off request verification", table: "Yuyu")
        )
        protectedToggle(
          Text("Require it to choose Full access"),
          lead: .icon(.shield),
          on: $beforeFullAccess,
          turnOffReason: String(localized: "Turn off Full access verification", table: "Yuyu")
        )
      } footer: {
        FormFootnoteMark {
          Text(AppLock.allowRequestsFooter)
        }
      }

      Section {
        SetRow(
          Text("Terminal lock"), note: Text("After 5 minutes away from a terminal"), lead: .icon(.terminal)
        ) {
          Pill("Always on", tone: .ok)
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
    _ title: Text, lead: SetLead, on setting: Binding<Bool>, turnOffReason: String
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
    return SetSwitch(title, lead: lead, on: isOn).disabled(verifying)
  }

  /// Shortens the lock delay immediately; increasing it requires Face ID or the passcode so a
  /// brief unlock cannot weaken App Lock.
  private func selectDelay(_ seconds: Int) {
    guard seconds != delay, !verifying else { return }
    if seconds < delay {
      delay = seconds
      AppLock.publishShareLock(openKettu)
      return
    }
    verifying = true
    Task { @MainActor in
      defer { verifying = false }
      delay = await AppLockState.resolveProtectedDelayChange(
        current: delay,
        requested: seconds,
        authenticate: { await AppLock.mayTurnOff(reason: String(localized: "Change app lock delay")) }
      )
      AppLock.publishShareLock(openKettu)
    }
  }

  private func name(_ seconds: Int) -> Text {
    switch seconds {
    case 0: Text("Immediately")
    case 60: Text("1 minute")
    default: Text("\(seconds / 60) minutes")
    }
  }
}
