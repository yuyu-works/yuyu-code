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
  @ViewBuilder let label: () -> Label
  @Environment(AppModel.self) private var app
  @State private var deleting = false

  private var ended: Bool { task.status != .running }

  var body: some View {
    Group {
      if ownsButtons {
        label()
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
    .contextMenu { menu }
    .alert(Text("Delete “\(task.title)”?"), isPresented: $deleting) {
      Button("Delete", role: .destructive) {
        DustCoordinator.shared.deleteTask(host: host, taskId: task.id)
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("The task and its steps' sessions can't be restored. Archive keeps them.")
    }
    .swipeActions(edge: .trailing) {
      if swipes && ended {
        // Not the destructive role, which takes the row away before the user has confirmed.
        SwipeButton(title: Text("Delete"), icon: .trash, color: Palette.dangerStrong) { deleting = true }
        SwipeButton(title: Text("Archive"), icon: .archive, color: Palette.violet) {
          update { _ = try await host.client.updateTask(task.id, archived: true) }
        }
      }
    }
    .swipeActions(edge: .leading) {
      if swipes {
        let pinned = task.pinnedAt != nil
        SwipeButton(
          title: pinned ? Text("Unpin") : Text("Pin"), icon: pinned ? .unpin : .pin, color: Palette.usageOrange
        ) {
          update { _ = try await host.client.updateTask(task.id, pinned: !pinned) }
        }
        SwipeButton(
          title: task.unread ? Text("Mark as read") : Text("Mark as unread"), icon: task.unread ? .circle : .inbox,
          color: Palette.control
        ) {
          update { _ = try await host.client.updateTask(task.id, unread: !task.unread) }
        }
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
          update { _ = try await host.client.updateTask(task.id, archived: true) }
        } label: {
          SwiftUI.Label("Archive", image: .archive)
        }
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
    Button {
      update { _ = try await host.client.updateTask(task.id, pinned: task.pinnedAt == nil) }
    } label: {
      SwiftUI.Label {
        task.pinnedAt == nil ? Text("Pin") : Text("Unpin")
      } icon: {
        Image(icon: task.pinnedAt == nil ? .pin : .unpin)
      }
    }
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
