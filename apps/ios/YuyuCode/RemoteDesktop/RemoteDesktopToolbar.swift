import SwiftUI
import YuyuKit

/// The four buttons that stay on screen: along the bottom, or down the right side of a phone held
/// sideways, where the one that was at the right end is at the top.
struct RemoteDesktopToolbar: View {
  enum Item: CaseIterable {
    case allWindows
    case desktop
    case keyboard
    case controls
  }

  let layout: RemoteDesktopLayout
  let overPicture: Bool
  /// Only the panel works while this phone may not control the computer.
  let canControl: Bool
  let panelOpen: Bool
  let onTap: (Item) -> Void

  var body: some View {
    let content = layout.toolbarContent
    let sideways = layout.form == .sideways
    let items = sideways ? Item.allCases.reversed() : Item.allCases
    let row = sideways ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
    ZStack(alignment: .topLeading) {
      if overPicture { ground.transition(.opacity) }
      row {
        ForEach(items, id: \.self) { cell($0) }
      }
      .frame(width: content.width, height: content.height)
      .offset(x: content.minX, y: content.minY)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .animation(.easeOut(duration: 0.2), value: overPicture)
  }

  /// On a phone it reaches the edge of the screen, past the home indicator.
  private var ground: some View {
    let bar = layout.toolbar
    let isRoomy = layout.form == .roomy
    return RoundedRectangle(cornerRadius: isRoomy ? 22 : 0, style: .continuous)
      .fill(.black.opacity(0.7))
      .frame(width: bar.width, height: isRoomy ? bar.height : layout.size.height - bar.minY)
      .offset(x: bar.minX, y: bar.minY)
  }

  private func cell(_ item: Item) -> some View {
    let works = canControl || item == .controls
    let isOn = item == .controls && panelOpen
    return Button {
      onTap(item)
    } label: {
      VStack(spacing: 3) {
        Image(icon: icon(of: item))
          .font(.system(size: 26))
          .frame(height: 28)
        name(of: item)
          .font(.desktop(12.5, .medium))
          .multilineTextAlignment(.center)
          .lineLimit(layout.form == .sideways ? 2 : 1)
          .minimumScaleFactor(0.75)
      }
      .foregroundStyle(isOn ? Palette.switchOn : .white)
      // Only what is seen gets fainter: the finger would go through a button this faint to the
      // computer's picture, which is a view of UIKit's.
      .opacity(works ? 1 : 0.38)
      .padding(.horizontal, 2)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .contentShape(Rectangle())
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }

  private func icon(of item: Item) -> ImageResource {
    switch item {
    case .allWindows: .allWindows
    case .desktop: .showDesktop
    case .keyboard: .screenKeyboard
    case .controls: .sliders
    }
  }

  private func name(of item: Item) -> Text {
    switch item {
    case .allWindows: Text("All windows", tableName: "Yuyu")
    case .desktop: Text("Desktop (remote desktop)", tableName: "Yuyu")
    case .keyboard: Text("Keyboard")
    case .controls: Text("Controls (remote desktop)", tableName: "Yuyu")
    }
  }
}

/// A button that dims and gives a little under the finger, whatever shape it has.
struct RemoteDesktopPressStyle: ButtonStyle {
  /// Hears when the finger comes down and when it is gone.
  var onPress: (Bool) -> Void = { _ in }
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.55 : 1)
      .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1)
      .animation(configuration.isPressed ? nil : .easeOut(duration: 0.18), value: configuration.isPressed)
      .onChange(of: configuration.isPressed) { onPress($1) }
  }
}

extension Font {
  /// The words on Remote Desktop's controls, which share a small screen with the computer's picture
  /// and so grow by a third at most.
  static func desktop(_ size: CGFloat, _ weight: UIFont.Weight = .regular) -> Font {
    Typography.scaled(size, weight, relativeTo: .caption, largest: desktopGrowth)
  }

  /// `length` grown as those words are.
  static func desktopSpace(_ length: CGFloat) -> CGFloat {
    let metrics = UIFontMetrics(forTextStyle: .caption1)
    return min(metrics.scaledValue(for: length, compatibleWith: Typography.sizeTraits), length * desktopGrowth)
  }

  private static let desktopGrowth: CGFloat = 1.3
}

/// Yuyu's own words where no SwiftUI text can look them up, in the language the app shows.
enum RemoteDesktopText {
  static func string(_ key: String.LocalizationValue) -> String {
    String(
      localized: key, table: "Yuyu", bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
  }
}
