import SwiftUI
import UserNotifications
import YuyuKit

/// Phone notifications settings under You: iOS permission status, per-computer notification pages
/// (with visible Unmute buttons on muted sessions), Live Activity + Dynamic Island scope
/// (`All activity` / `Needs you only`), and Lock Screen details privacy toggle.
struct YouNotificationsView: View {
  @Environment(AppModel.self) private var app
  @Environment(ThemeStore.self) private var themes
  @State private var themeSounds = ThemeSoundManager.shared

  var body: some View {
    @Bindable var notifications = NotificationsModel.shared
    let _ = themeSounds.revision
    let _ = themes.generation
    let denied = notifications.authorization == .denied
    let device = UIDevice.current.model
    Form {
      if !app.instancePolicy.allowsVendorPush {
        Section {
          Banner(tone: .neutral, icon: .bellOff) {
            VStack(alignment: .leading, spacing: 4) {
              Text("Push notifications aren’t used here", tableName: "Yuyu").fontWeight(.semibold)
              Text(
                "Company servers stay off the internet. Open Yuyu Code to check for updates.",
                tableName: "Yuyu")
            }
            .lineSpacing(2)
          }
          .padding(.top, 8)
          .formBareRow()
        }
      } else if denied {
        Section {
          Banner(tone: .fox, icon: .bellOff) {
            VStack(alignment: .leading, spacing: 0) {
              Text("Notifications are off for Kettu").fontWeight(.semibold)
              Text(
                "Your computers can't tell this \(device) when an agent needs you. Turn them on in iOS Settings."
              )
              if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                Link(destination: url) {
                  HStack(spacing: 5) {
                    Text("Open iOS Settings")
                    Image(icon: .external).font(Typography.icon(13))
                  }
                }
                .buttonStyle(.secondary(.small))
                .padding(.top, 10)
              }
            }
            .lineSpacing(2)
          }
          .padding(.top, 8)
          .formBareRow()
        }
      } else {
        Section {
          permissionRow(status: notifications.authorization)
          if notifications.authorization != .notDetermined,
            let url = URL(string: UIApplication.openNotificationSettingsURLString)
          {
            OutLink(title: Text("Banners and sounds"), icon: .settings, value: Text("iOS Settings"), url: url)
          }
        } footer: {
          if app.localMode {
            FormFootnoteMark {
              Text(
                "In Local, your computers can't send notifications, which go through Kettu's push service. Sign in to Kettu under You › Account to get them."
              )
            }
          }
        }
      }

      if !app.hosts.isEmpty {
        Section {
          ForEach(app.hosts) { host in
            hostRow(host)
          }
        } header: {
          Text("From your computers")
        } footer: {
          FormFootnoteMark {
            if denied {
              Text("Your choices are kept. They apply once iOS lets Kettu notify you.")
            } else {
              Text("Each computer sends only the kinds you turn on for it.")
            }
          }
        }
      }

      Section {
        Toggle(isOn: $notifications.liveActivity) {
          TwoLineLabel(
            title: Text("Live Activity"),
            note: Text("Show live status on the Lock Screen and Dynamic Island"),
            icon: .activity)
        }
        if notifications.liveActivity {
          Picker(selection: $notifications.liveActivityProgress) {
            Text("All activity").tag(true)
            Text("Needs you only").tag(false)
          } label: {
            TwoLineLabel(
              title: Text("Show on Dynamic Island"),
              note: notifications.liveActivityProgress
                ? Text("Approvals, running progress, finished turns and limits")
                : Text("Only waiting requests and errors"),
              icon: .sliders)
          }
          .pickerStyle(.menu)
          Toggle(isOn: $notifications.liveActivitySound) {
            TwoLineLabel(
              title: Text("Play sound on state changes"),
              note: Text("Alert on approvals, finished turns, errors, or limits; silent while running"),
              icon: .volumeUp)
          }
        }
        NavigationLink(value: AppRoute.you(.notificationSounds)) {
          LabeledContent {
            Text(
              verbatim: notifications.soundsSummary(
                themeName: themes.activeThemeName,
                hasThemeSounds: themeSounds.hasAnyActiveThemeSound))
          } label: {
            TwoLineLabel(
              title: Text("Sounds"),
              note: Text("Different tones by status, with preview"),
              icon: .volume)
          }
        }
        Toggle(isOn: $notifications.showDetails) {
          TwoLineLabel(
            title: Text("Show details on the Lock Screen"),
            note: Text("Off: a notification only says which computer needs you"),
            icon: .eye)
        }
        .disabled(denied)
      } header: {
        Text("On this \(device)")
      }
    }
    .formPage(Text("Notifications"))
    .task { await notifications.refreshAuthorization() }
  }

  private func permissionRow(status: UNAuthorizationStatus) -> some View {
    LabeledContent {
      switch status {
      case .notDetermined:
        Button("Turn on") { Task { await NotificationsModel.shared.requestAuthorization() } }
      case .denied:
        Text("Off").foregroundStyle(Palette.danger)
      default:
        HStack(spacing: 6) {
          ConnectionMark(signal: .online, size: 8)
          Text("Allowed")
        }
      }
    } label: {
      Label("iOS notifications", image: .bell)
    }
  }

  private func hostRow(_ host: HostModel) -> some View {
    let state = NotificationsModel.shared.states[host.id]
    let unavailable: LocalizedStringKey =
      host.state == .connected && !host.features.contains(Push.feature) ? "Needs a newer Kettu" : "Not read yet"
    return NavigationLink(value: AppRoute.manage(host.id, .notifications)) {
      LabeledContent {
        if !host.state.isConnected {
          HStack(spacing: 6) {
            ConnectionMark(signal: .offline, size: 8)
            Text("Offline")
          }
        }
      } label: {
        Label {
          VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: host.displayName).lineLimit(1)
            Group {
              if let state { Text(verbatim: NotificationKind.summary(state.choices)) } else { Text(unavailable) }
            }
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
          }
        } icon: {
          HostIcon(host.info, size: 19, relativeTo: .callout)
        }
      }
    }
  }
}
