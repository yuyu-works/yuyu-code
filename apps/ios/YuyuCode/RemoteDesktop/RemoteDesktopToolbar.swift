import SwiftUI
import YuyuKit

/// The four buttons that stay on screen: along the bottom, or down the right side of a phone held
/// sideways, where the one that was at the right end is at the top, below the delay.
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
    let font = Font.desktop(
      12.5, .medium, for: items.map(name), on: sideways ? 2 : 1,
      in: (sideways ? content.width : content.width / CGFloat(items.count)) - 4)
    ZStack(alignment: .topLeading) {
      if overPicture { ground.transition(.opacity) }
      row {
        ForEach(items, id: \.self) { cell($0, font) }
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

  private func cell(_ item: Item, _ font: Font) -> some View {
    let works = canControl || item == .controls
    let isOn = item == .controls && panelOpen
    return Button {
      onTap(item)
    } label: {
      VStack(spacing: 3) {
        Image(icon: icon(of: item))
          .font(.system(size: 26))
          .frame(height: 28)
        Text(verbatim: name(of: item))
          .font(font)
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
      .contentShape(Area(below: item == .allWindows ? layout.toolbar.maxY - layout.toolbarContent.maxY : 0))
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityAddTraits(isOn ? .isSelected : [])
  }

  /// What a finger may hit of a button. That of the lowest one goes on to the edge of the screen.
  private nonisolated struct Area: Shape {
    let below: CGFloat

    func path(in rect: CGRect) -> Path {
      Path(CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height + below))
    }
  }

  private func icon(of item: Item) -> ImageResource {
    switch item {
    case .allWindows: .allWindows
    case .desktop: .showDesktop
    case .keyboard: .screenKeyboard
    case .controls: .sliders
    }
  }

  private func name(of item: Item) -> String {
    switch item {
    case .allWindows: RemoteDesktopText.string("All windows")
    case .desktop: RemoteDesktopText.string("Desktop (remote desktop)")
    case .keyboard:
      String(localized: "Keyboard", bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
    case .controls: RemoteDesktopText.string("Controls (remote desktop)")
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

  /// The same for the names of keys that share a row: all as large as the one with the least room
  /// allows, so that on up to `lines` lines each breaks between words only. Those names fit at the
  /// usual text size; `always` is for words that may not.
  static func desktop(
    _ size: CGFloat, _ weight: UIFont.Weight, for names: [String], on lines: Int, in width: CGFloat,
    always: Bool = false
  ) -> Font {
    let font = Typography.system(size, weight, like: .caption1, largest: desktopGrowth)
    guard always || font.pointSize > size else { return Font(font) }
    // A word that fits to the point may still be broken, so it gets one to spare.
    let need = (names.map { narrowest($0, font, on: lines) }.max() ?? 0) + 1
    return Font(need > width ? font.withSize(font.pointSize * width / need) : font)
  }

  private static func narrowest(_ name: String, _ font: UIFont, on lines: Int) -> CGFloat {
    func width(_ part: Substring) -> CGFloat {
      (part.trimmingCharacters(in: .whitespaces) as NSString).size(withAttributes: [.font: font]).width
    }
    var narrowest = width(name[...])
    guard lines > 1 else { return narrowest }
    name.enumerateSubstrings(in: name.startIndex..., options: [.byWords, .substringNotRequired]) { _, word, _, _ in
      narrowest = min(narrowest, max(width(name[..<word.lowerBound]), width(name[word.lowerBound...])))
    }
    return narrowest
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
