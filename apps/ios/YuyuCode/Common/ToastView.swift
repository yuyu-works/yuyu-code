import SwiftUI

/// The kit's toast (`.toast`): a dark pill with an optional icon, what happened and an optional
/// action in bold white.
struct ToastPill: View {
  var icon: ImageResource?
  var iconTint: Color = Palette.toastInk
  let text: Text
  var showAllLines = false
  var actionTitle: Text?
  var action: (() -> Void)?
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    HStack(spacing: 9) {
      if let icon { Image(icon: icon).font(Typography.icon(17)).foregroundStyle(iconTint) }
      text
        .font(Typography.scaled(14.5, relativeTo: .subheadline))
        .foregroundStyle(Palette.toastInk)
        // Enough for a whole sentence with a computer's name in it, in large type too.
        .lineLimit(showAllLines ? nil : (typeSize.isAccessibilitySize ? 12 : 4))
        .truncationMode(.middle)
        .padding(.vertical, 6)
      if let actionTitle, let action {
        Button(action: action) {
          actionTitle.font(Typography.scaled(14.5, .semibold, relativeTo: .subheadline)).foregroundStyle(.white)
        }
        .buttonStyle(.plain)
        .frame(minHeight: 44)
        .padding(.leading, 6)
      }
    }
    .padding(.horizontal, 16)
    .frame(minHeight: 44)
    // A capsule at one line, whose ends stay as round when the words take more.
    .background(Palette.toast, in: RoundedRectangle(cornerRadius: 22))
    .shadow(color: Color(hex: 0x0A1018).opacity(0.5), radius: 15, y: 12)
    .padding(.horizontal, 24)
  }
}

/// The app's toast: what happened and Undo, or the action it names; it leaves by itself after a
/// few seconds.
struct ToastView: View {
  let toast: Toast
  let close: () -> Void

  private var action: Text { toast.action.map { Text(verbatim: $0) } ?? Text("Undo") }

  var body: some View {
    ToastPill(text: Text(toast.message), actionTitle: action) {
      toast.undo()
      close()
    }
    .accessibilityElement(children: .combine)
    .accessibilityAction(named: action) {
      toast.undo()
      close()
    }
    .task {
      AccessibilityNotification.Announcement(toast.message).post()
      // Another toast in its place ends the wait, and stays.
      guard (try? await Task.sleep(for: .seconds(toast.seconds))) != nil else { return }
      close()
    }
  }
}
