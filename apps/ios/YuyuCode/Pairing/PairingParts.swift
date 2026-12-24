import SwiftUI
import YuyuKit

// What every step of pairing with a computer is made of, worded as on the desktop
// and Android: the mark of how far the two got, the title, what it means, and the target's facts.

/// One step of a pairing. The mark and the title stay put from step to step.
struct PairingPage<Content: View, Actions: View>: View {
  let reach: PairingReach.State
  let title: Text
  let detail: Text
  @ViewBuilder let content: () -> Content
  @ViewBuilder let actions: () -> Actions

  var body: some View {
    StartPage {
      VStack(spacing: 0) {
        StartCenterHead(title: title, detail: detail) { PairingReach(state: reach) }
        VStack(spacing: 0) { content() }
          .padding(.horizontal, 20)
          .padding(.top, 24)
      }
      .padding(.top, 64)
    } actions: {
      actions()
    }
    .modifier(HiddenInAppSwitcher())
  }
}

/// This device and the other one, and between them how far they got: gray until asked to connect,
/// then lit one after another, or cut, or joined.
struct PairingReach: View {
  enum State {
    case asking, connecting, cut, joined
    /// The time was up.
    case late
  }

  let state: State
  var other = ImageResource.computer
  var size: CGFloat = 60

  var body: some View {
    HStack(spacing: 14) {
      node(UIDevice.current.userInterfaceIdiom == .pad ? .tablet : .phone)
      Group {
        switch state {
        case .asking: PairingDots()
        case .connecting: PairingDots(isLit: true)
        case .cut:
          Image(icon: .close).font(.system(size: 13)).foregroundStyle(Palette.danger)
            .frame(width: 26, height: 26)
            .background(Palette.dangerTint, in: Circle())
            .overlay(Circle().strokeBorder(Palette.dangerBorder, lineWidth: 0.5))
        case .joined: PairingJoined()
        case .late:
          Image(icon: .clock).font(.system(size: 15)).foregroundStyle(Palette.ink3)
            .frame(width: 26, height: 26)
            .background(Palette.subtle, in: Circle())
        }
      }
      .frame(width: 42)
      node(other)
    }
    .accessibilityHidden(true)
  }

  private func node(_ icon: ImageResource) -> some View {
    Bubble(size: size) { Image(icon: icon).font(.system(size: size * 0.4)).foregroundStyle(Palette.ink) }
  }
}

/// Four dots in gray, or lit one after another while something is waited for.
struct PairingDots: View {
  var isLit = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if !isLit {
      dots { _ in Palette.lineStrong }
    } else if reduceMotion {
      dots { Palette.control.opacity([0.35, 0.6, 1, 1][$0]) }
    } else {
      TimelineView(.periodic(from: .now, by: 0.05)) { context in
        let time = context.date.timeIntervalSinceReferenceDate
        dots { Palette.control.opacity(Self.hop(time - Double($0) * 0.15)) }
      }
    }
  }

  private func dots(_ color: @escaping (Int) -> Color) -> some View {
    HStack(spacing: 6) {
      ForEach(0..<4, id: \.self) { Circle().fill(color($0)).frame(width: 5, height: 5) }
    }
  }

  private static func hop(_ time: TimeInterval) -> Double {
    let phase = (time / 1.2).truncatingRemainder(dividingBy: 1)
    if phase < 0.3 { return 0.25 + 0.75 * phase / 0.3 }
    return phase < 0.7 ? 1 - 0.75 * (phase - 0.3) / 0.4 : 0.25
  }
}

/// The dots run together into a line, and that turns into a tick.
private struct PairingJoined: View {
  static let line = 0.18
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var isLine = false
  @State private var isTick = false

  var body: some View {
    ZStack {
      Capsule().fill(Palette.control).frame(width: 38, height: 3)
        .scaleEffect(x: isLine ? 1 : 0.2)
        .opacity(isTick ? 0 : 1)
      Image(icon: .check).font(.system(size: 13)).foregroundStyle(Palette.success)
        .frame(width: 26, height: 26)
        .background(Palette.successTint, in: Circle())
        .scaleEffect(isTick ? 1 : 0.6)
        .opacity(isTick ? 1 : 0)
    }
    .task {
      guard !reduceMotion else {
        (isLine, isTick) = (true, true)
        return
      }
      withAnimation(.easeOut(duration: Self.line)) { isLine = true }
      try? await Task.sleep(for: .seconds(Self.line))
      withAnimation(.easeOut(duration: Self.line)) { isTick = true }
    }
  }
}

/// What a pairing is with: the code before it is looked up, then where the computer is and its key.
struct PairingTarget: View {
  let preview: PairingStart.Preview
  @Environment(AppModel.self) private var app
  @State private var showsAll = false

  var body: some View {
    switch preview {
    case .shortCode(let code):
      let groups = code.split(separator: "-").map(String.init)
      PairCodeDigits(groups: groups, size: 32, ground: PairingBlock.color)
    case .addresses(let direct, let relays, let fingerprint):
      VStack(spacing: 0) {
        if !direct.isEmpty {
          PairingFact(icon: .wifi, name: Text("Address")) {
            ForEach(showsAll ? direct : Array(direct.prefix(1)), id: \.self) { Text(verbatim: $0).font(Self.mono) }
            if direct.count > 1 {
              Button {
                showsAll.toggle()
              } label: {
                if showsAll {
                  Text("Show less")
                } else {
                  Text("\(direct.count - 1) more addresses", tableName: "Yuyu")
                }
              }
              .font(.footnote.weight(.medium))
              .foregroundStyle(Palette.primaryInk)
            }
          }
        }
        if !relays.isEmpty {
          if !direct.isEmpty { Divider() }
          PairingFact(icon: .relay, name: Text("Relay")) {
            ForEach(names(relays), id: \.self) { Text(verbatim: $0) }
          }
        }
        if let fingerprint {
          if !direct.isEmpty || !relays.isEmpty { Divider() }
          PairingFact(icon: .key, name: Text("Key fingerprint", tableName: "Yuyu")) {
            Text(verbatim: fingerprint).font(Self.mono)
          }
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 2)
      .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      if direct.isEmpty && relays.isEmpty {
        PairingNote(text: Text("No address in this link", tableName: "Yuyu"))
      }
    }
  }

  private static let mono = Typography.mono(14, relativeTo: .subheadline)

  /// Ours by what it is, any other by its host, which nothing vouches for.
  private func names(_ origins: [String]) -> [String] {
    let main = app.account.services.relay
    let official = app.account.regionStatus.snapshot.officialOrigins
    var names: [String] = []
    for origin in origins {
      let name =
        official.contains(origin) || Relay.isTrusted(origin, main: main)
        ? String(localized: "Official relay") : String(localized: "Own relay · \(OwnRelay.name(origin))")
      if !names.contains(name) { names.append(name) }
    }
    return names
  }
}

private struct PairingFact<Value: View>: View {
  let icon: ImageResource
  let name: Text
  @ViewBuilder let value: () -> Value
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    // Beside its name, large text would leave an address a few characters a line.
    let stacked = textSize.isAccessibilitySize
    let layout =
      stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 9))
    layout {
      HStack(spacing: 9) {
        Image(icon: icon).font(.system(size: 17)).foregroundStyle(.secondary).frame(width: 20)
          .accessibilityHidden(true)
        name.foregroundStyle(.secondary).fixedSize()
      }
      VStack(alignment: stacked ? .leading : .trailing, spacing: 4) { value() }
        .multilineTextAlignment(stacked ? .leading : .trailing)
        .frame(maxWidth: .infinity, alignment: stacked ? .leading : .trailing)
    }
    .font(.subheadline)
    .padding(.vertical, 8)
    .frame(minHeight: 50)
    .accessibilityElement(children: .contain)
  }
}

/// The small line under a step's block.
struct PairingNote: View {
  let text: Text

  var body: some View {
    text
      .font(.footnote)
      .foregroundStyle(Palette.ink3)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.top, 10)
  }
}

/// The ground of the facts and the digits.
enum PairingBlock {
  static let color = Color(
    uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(Palette.card) : UIColor(Palette.subtle) })
}

/// Covers a page as soon as the app leaves the front, before the app switcher takes its picture.
struct HiddenInAppSwitcher: ViewModifier {
  /// The system asks for Face ID over the page, which takes the app out of the front too.
  var isAsking = false
  @Environment(\.scenePhase) private var phase

  func body(content: Content) -> some View {
    content.overlay {
      if phase == .background || (phase == .inactive && !isAsking) { Palette.app.ignoresSafeArea() }
    }
  }
}
