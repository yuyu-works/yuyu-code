import SwiftUI
import YuyuKit

/// A task row on Home: a tap opens the task's page, a long press its menu, and the swipes archive
/// or delete an ended task from the right, pin it or mark it unread from the left.
struct HomeTaskRow<Label: View>: View {
  let host: HostModel
  let task: TaskSummary
  var swipes = true
  /// The row holds buttons of its own, so it is tapped as a whole instead of being one button.
  var holdsButtons = false
  var ownsButtons = false
  var drag: HomeRowDrag? = nil
  @ViewBuilder let label: () -> Label
  @Environment(AppModel.self) private var app
  @State private var deleting = false

  private var ended: Bool { task.status != .running }

  var body: some View {
    Group {
      if ownsButtons {
        label().homeCardPreview(enabled: drag == nil)
      } else if holdsButtons {
        label()
          .onTapGesture(perform: open)
          .accessibilityAction(named: "Open the task", open)
      } else {
        Button(action: open, label: label)
          .buttonStyle(RowPressStyle())
          .accessibilityElement(children: .combine)
      }
    }
    .homeRowInteraction(
      drag: drag,
      uiMenu: {
        HomeContextMenus.taskMenu(
          host: host,
          task: task,
          toggleUnread: { update { _ = try await host.client.updateTask(task.id, unread: !task.unread) } },
          archive: archive,
          delete: { deleting = true },
          app: app
        )
      },
      swiftUIMenu: { menu }
    )
    .alert(Text("Delete “\(task.title)”?"), isPresented: $deleting) {
      Button("Delete", role: .destructive) {
        DustCoordinator.shared.deleteTask(host: host, taskId: task.id)
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("The task and its steps' sessions can't be restored. Archive keeps them.")
    }
    .swipeActions(edge: .trailing) {
      if swipes && ended && host.state.isConnected {
        HomeSwipeButton(.archive, action: archive)
        HomeSwipeButton(.delete) { deleting = true }
      }
    }
    .swipeActions(edge: .leading) {
      if swipes && host.state.isConnected {
        HomeSwipeButton(task.unread ? .read : .unread) {
          update { _ = try await host.client.updateTask(task.id, unread: !task.unread) }
        }
        let pinned = task.pinnedAt != nil
        HomeSwipeButton(pinned ? .unpin : .pin) {
          update { _ = try await host.client.updateTask(task.id, pinned: !pinned) }
        }
      }
    }
  }

  private func archive() {
    update {
      _ = try await host.client.updateTask(task.id, archived: true)
      app.toast = Toast(message: String(localized: "Archived “\(task.title)”")) {
        update { _ = try await host.client.updateTask(task.id, archived: false) }
      }
    }
  }

  @ViewBuilder private var menu: some View {
    Section {
      pinButton
      unreadButton
      if !ended { FollowMenuItem(subject: .task(hostId: host.id, taskId: task.id)) }
    }
    if ended {
      Section {
        Button {
          archive()
        } label: {
          SwiftUI.Label("Archive", image: .archive)
        }
        .disabled(!host.state.isConnected)
        Button(role: .destructive) {
          deleting = true
        } label: {
          SwiftUI.Label("Delete…", image: .trash)
        }
        .destructiveMenuIcon()
      }
    }
  }

  private var pinButton: some View {
    PinSystemMenuItem(target: PinPickerTarget(subject: .task(host, task)), disabled: !host.state.isConnected)
  }

  private var unreadButton: some View {
    Button {
      update { _ = try await host.client.updateTask(task.id, unread: !task.unread) }
    } label: {
      SwiftUI.Label {
        task.unread ? Text("Mark as read") : Text("Mark as unread")
      } icon: {
        Image(icon: task.unread ? .circle : .dot)
      }
    }
  }

  private func update(_ action: @escaping () async throws -> Void) {
    Task {
      do { try await action() } catch { host.actionError = host.words(for: error) }
    }
  }

  private func open() {
    app.open(TaskRef(hostId: host.id, taskId: task.id))
  }
}
