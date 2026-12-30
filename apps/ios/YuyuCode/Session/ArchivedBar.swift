import YuyuKit
import SwiftUI

/// In the composer's place where a conversation is there to read: why, and the way back.
struct ReadOnlyBar<Action: View>: View {
  let message: Text
  @ViewBuilder var action: Action

  var body: some View {
    HStack(spacing: 12) {
      message
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      action
        .buttonStyle(.primary(.thread))
        .fixedSize(horizontal: true, vertical: false)
    }
    .padding(EdgeInsets(top: 8, leading: 18, bottom: 8, trailing: 10))
    .frame(minHeight: 62)
    .raised(.popover, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    .padding(.horizontal, 12)
    .padding(.bottom, 2)
    .accessibilityElement(children: .contain)
  }
}

/// In the composer's place while the conversation is archived. Delete is in the title's menu.
struct ArchivedBar: View {
  let model: SessionModel

  var body: some View {
    ReadOnlyBar(message: Text("Archived. You can only read it.", tableName: "Yuyu")) {
      Button {
        model.host.unarchive(model.id)
      } label: {
        Text("Restore", tableName: "Yuyu")
      }
      .disabled(!model.host.state.isConnected)
    }
  }
}

/// Has an offline computer tried again, and says so while it is.
struct ReconnectButton: View {
  let host: HostModel

  var body: some View {
    Button {
      host.retry()
    } label: {
      if host.signal.isBusy {
        HStack(spacing: 7) {
          DotMatrix(size: 14, tint: Palette.ink3)
          Text("Connecting (bar)", tableName: "Yuyu")
        }
      } else {
        Text("Reconnect")
      }
    }
    .disabled(host.signal.isBusy)
  }
}

/// An archived project must be restored explicitly before resuming its sessions.
struct ArchivedProjectBar: View {
  let host: HostModel
  let project: Project

  var body: some View {
    ReadOnlyBar(message: Text("This session's project (\(project.name)) is archived and no longer takes messages.")) {
      Button("Restore project") { host.unarchiveProject(project.path) }
        .disabled(!host.state.isConnected)
    }
  }
}
