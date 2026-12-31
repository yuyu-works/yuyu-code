import SwiftUI
import YuyuKit

extension RemoteDesktopShortcut {
  func symbol(mac: Bool) -> String {
    key(isMac: mac).symbol(isMac: mac, space: RemoteDesktopText.string("Space"))
  }

  func title(mac: Bool) -> String {
    guard let preset = titleKey(isMac: mac) else { return name ?? symbol(mac: mac) }
    return ShownLanguage.resources(of: .main).localizedString(forKey: preset.key, value: nil, table: preset.table)
  }
}

/// Keep the controls in their own scroll view so a swipe across the strip never steers the pointer.
struct RemoteDesktopShortcutBar: View {
  let stream: RemoteDesktopStream
  let bounds: CGRect
  let sideways: Bool
  @Binding var editing: Bool

  var body: some View {
    let stack = sideways ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
    ScrollView(sideways ? .vertical : .horizontal) {
      stack {
        ForEach(stream.shortcuts.activeItems) { item in
          let title = item.title(mac: stream.hostIsMacOS)
          Button {
            guard !editing, stream.sendShortcut(item) else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
          } label: {
            label(title)
          }
          .buttonStyle(ShortcutPressStyle())
          .simultaneousGesture(LongPressGesture(minimumDuration: 0.45).onEnded { _ in edit() })
          .accessibilityLabel(Text("Shortcut, \(title)", tableName: "Yuyu"))
          .accessibilityAction(named: Text("Edit shortcuts", tableName: "Yuyu")) { edit() }
        }
        Button(action: edit) {
          Image(icon: .plus)
            .font(Typography.icon(22))
            .foregroundStyle(.white.opacity(0.72))
            .frame(width: sideways ? bounds.width : 48, height: sideways ? 48 : bounds.height)
            .overlay {
              RoundedRectangle(cornerRadius: 11)
                .strokeBorder(.white.opacity(0.28), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(ShortcutPressStyle(add: true))
        .accessibilityLabel(Text("Edit shortcuts", tableName: "Yuyu"))
      }
      .frame(minHeight: bounds.height)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollIndicators(.hidden)
    .frame(width: bounds.width, height: bounds.height)
    .contentShape(Rectangle())
    .offset(x: bounds.minX, y: bounds.minY)
  }

  @ViewBuilder private func label(_ title: String) -> some View {
    if sideways {
      let twoRows = title.count == 4 && title.allSatisfy { !$0.isASCII }
      let text = twoRows ? String(title.prefix(2)) + "\n" + String(title.suffix(2)) : title
      Text(verbatim: text)
        .font(.desktop(14, .medium))
        .multilineTextAlignment(.center)
        .padding(.horizontal, 2)
        .padding(.vertical, 4)
        .frame(width: bounds.width)
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: 48)
    } else {
      Text(verbatim: title)
        .font(.desktop(14.5, .medium))
        .fixedSize()
        .padding(.horizontal, 12)
        .frame(minWidth: 52, minHeight: bounds.height)
    }
  }

  private func edit() {
    guard stream.shortcutInput.enabled else { return }
    stream.stopScrollGlide()
    stream.releaseHeldButtons()
    if !stream.shortcuts.isReady { stream.shortcuts.reload() }
    editing = true
  }
}

private struct ShortcutPressStyle: ButtonStyle {
  var add = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(.white)
      .background(
        configuration.isPressed ? Color(red: 0.36, green: 0.60, blue: 1) : .white.opacity(add ? 0 : 0.13),
        in: RoundedRectangle(cornerRadius: 11))
      .contentShape(Rectangle())
      .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1)
      .animation(configuration.isPressed ? nil : .easeOut(duration: 0.16), value: configuration.isPressed)
  }
}
