import SwiftUI
import YuyuKit

// The kit's controls (`.btn`, `.gbtn`, `.send`, `.cbtn`, `.avatar`): buttons, the bars' glass
// buttons, the composer's send and + buttons and the account's picture. A computer's connection
// dot is `ConnectionMark`.

/// The buttons. One `.primary` per screen, a blue tint; `.secondary` white with a hairline;
/// `.danger` red on its tint for Stop and destructive confirms; `.ghost` and `.quiet` for the
/// least; `.ink` only for the composer's Stop and the first run's Continue.
struct YuyuButtonStyle: ButtonStyle {
  /// `allow` and `deny` answer a request: green lets it happen and red stops it. `allowOutline`
  /// allows something destructive.
  enum Kind { case primary, secondary, danger, destructiveOutline, ghost, quiet, ink, allow, allowOutline, deny }
  /// `.sm` 30 points high, the default 36, `.lg` 48; `thread` 38, in a card of a conversation, with
  /// the reach of 44.
  enum Size { case small, regular, thread, large }

  var kind: Kind = .secondary
  var size: Size = .regular
  /// Stretches to the width offered, as the buttons of a card's row do.
  var fill = false
  /// A capsule instead of the rounded square.
  var pill = false
  /// An answer in the dock: 50 points high, radius 17.
  var dock = false
  /// An answer on a request card (`.nq-acts`): 42 points high, radius 13.
  var card = false
  @Environment(\.isEnabled) private var isEnabled
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  func makeBody(configuration: Configuration) -> some View {
    let shape = RoundedRectangle(cornerRadius: pill ? height / 2 : radius, style: .continuous)
    configuration.label
      .font(font)
      .lineLimit(1)
      .labelStyle(ButtonLabelStyle(gap: size == .small ? 5 : 6))
      .foregroundStyle(ink)
      .loadingInk(ink)
      .padding(.horizontal, padding)
      // Room above and below the words once large text fills the height.
      .padding(.vertical, size == .thread ? 5 : 0)
      .frame(maxWidth: fill ? .infinity : nil, minHeight: height)
      .background { ground(shape, pressed: configuration.isPressed) }
      .contentShape(shape.inset(by: size == .thread ? -3 : 0))
      .opacity(configuration.isPressed ? (kind == .destructiveOutline ? 1 : 0.72) : isEnabled ? 1 : 0.45)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }

  @ViewBuilder private func ground(_ shape: RoundedRectangle, pressed: Bool) -> some View {
    switch kind {
    case .primary: shape.fill(Palette.primaryBg)
    case .secondary: Color.clear.raised(.control, in: shape)
    case .danger: shape.fill(Palette.dangerTint).overlay(shape.strokeBorder(Palette.dangerBorder, lineWidth: 0.5))
    case .destructiveOutline:
      if pressed {
        shape.fill(Palette.dangerTint).overlay(shape.strokeBorder(Palette.dangerBorder, lineWidth: 0.5))
      } else {
        shape.fill(Palette.card).overlay(shape.strokeBorder(Palette.lineStrong, lineWidth: 0.5))
      }
    case .ghost: Color.clear
    case .quiet: shape.fill(Palette.subtle)
    case .ink: shape.fill(Palette.inkFill)
    case .allow: shape.fill(Palette.allowFill)
    case .allowOutline: shape.strokeBorder(Palette.allowEdge, lineWidth: 1.2)
    case .deny: shape.fill(Palette.denyFill)
    }
  }

  private var ink: Color {
    switch kind {
    case .primary: Palette.primaryInk
    case .secondary, .quiet: Palette.ink
    case .danger, .destructiveOutline: Palette.danger
    case .ghost: Palette.ink2
    case .ink: Palette.onFill
    case .allow, .allowOutline: Palette.allowInk
    case .deny: Palette.denyInk
    }
  }

  private var height: CGFloat {
    if dock { return 50 }
    if card { return 42 }
    return switch size {
    case .small: 30
    case .regular: 36
    case .thread: 38
    case .large: 48
    }
  }

  private var radius: CGFloat {
    if dock { return 17 }
    if card { return 13 }
    return switch size {
    case .small: 9
    case .regular: 11
    case .thread: 12
    case .large: 15
    }
  }

  private var padding: CGFloat {
    // The kit's stretched buttons (`.flex1`, `.dock-acts .btn`) keep their room for the words.
    if dock { return 12 }
    if fill { return 6 }
    return switch size {
    case .small: 11
    case .regular: 14
    case .thread: 16
    case .large: 18
    }
  }

  private var font: Font {
    if dock { return Typography.Role.bodyMedium.font(protected: protectedSurface) }
    if card { return Typography.scaled(15.5, .medium, relativeTo: .subheadline, protected: protectedSurface) }
    return switch size {
    case .small: Typography.Role.buttonSmall.font(protected: protectedSurface)
    case .regular: Typography.Role.button.font(protected: protectedSurface)
    case .thread:
      Typography.scaled(
        15.5, kind == .primary ? .semibold : .medium, relativeTo: .callout, protected: protectedSurface)
    case .large: Typography.Role.buttonLarge.font(protected: protectedSurface)
    }
  }
}

/// A button's icon and title side by side, the icon a little smaller than the words.
private struct ButtonLabelStyle: LabelStyle {
  let gap: CGFloat

  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: gap) {
      AskingIcon { configuration.icon.imageScale(.small) }
      configuration.title
    }
  }
}

extension ButtonStyle where Self == YuyuButtonStyle {
  /// The one primary action of a screen: the blue tint.
  static var primary: YuyuButtonStyle { YuyuButtonStyle(kind: .primary) }
  /// A white button with a hairline.
  static var secondary: YuyuButtonStyle { YuyuButtonStyle(kind: .secondary) }
  /// Stop and destructive confirms: red on the danger tint.
  static var danger: YuyuButtonStyle { YuyuButtonStyle(kind: .danger) }

  static func primary(_ size: YuyuButtonStyle.Size = .regular, fill: Bool = false, pill: Bool = false)
    -> YuyuButtonStyle
  {
    YuyuButtonStyle(kind: .primary, size: size, fill: fill, pill: pill)
  }

  static func secondary(_ size: YuyuButtonStyle.Size = .regular, fill: Bool = false, pill: Bool = false)
    -> YuyuButtonStyle
  {
    YuyuButtonStyle(kind: .secondary, size: size, fill: fill, pill: pill)
  }

  static func danger(_ size: YuyuButtonStyle.Size = .regular, fill: Bool = false, pill: Bool = false)
    -> YuyuButtonStyle
  {
    YuyuButtonStyle(kind: .danger, size: size, fill: fill, pill: pill)
  }

  /// Words alone, in the secondary ink.
  static func ghost(_ size: YuyuButtonStyle.Size = .regular, fill: Bool = false) -> YuyuButtonStyle {
    YuyuButtonStyle(kind: .ghost, size: size, fill: fill)
  }

  /// On the sunk gray, for the least of a row of buttons.
  static func quiet(_ size: YuyuButtonStyle.Size = .regular, fill: Bool = false, pill: Bool = false)
    -> YuyuButtonStyle
  {
    YuyuButtonStyle(kind: .quiet, size: size, fill: fill, pill: pill)
  }

  /// The ink fill: the first run's Continue, nothing else.
  static func ink(_ size: YuyuButtonStyle.Size = .regular, fill: Bool = false, pill: Bool = false)
    -> YuyuButtonStyle
  {
    YuyuButtonStyle(kind: .ink, size: size, fill: fill, pill: pill)
  }
}

/// The kit's round glass button in a bar (`.gbtn`), 42 points: an icon, or a short word.
struct GlassButton<Label: View>: View {
  var prominent = false
  let action: () -> Void
  @ViewBuilder var label: Label

  var body: some View {
    let button = Button(action: action) {
      label
        .font(.system(size: 17, weight: .medium))
        .foregroundStyle(prominent ? Palette.primaryInk : Palette.ink)
        .frame(minWidth: 42, minHeight: 42)
        .contentShape(Capsule())
    }
    if #available(iOS 26.0, *) {
      button
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: Capsule())
    } else {
      // iOS 18 无原生玻璃按压光泽，使用轻缩放提供触控反馈。
      button
        .buttonStyle(PressScale(scale: 0.93))
        .yuyuGlass(in: Capsule(), interactive: true)
    }
  }
}

extension GlassButton where Label == AnyView {
  init(_ icon: ImageResource, label: LocalizedStringKey, action: @escaping () -> Void) {
    self.action = action
    self.label = AnyView(Image(icon: icon).font(Typography.icon(20)).accessibilityLabel(Text(label)))
  }
}

/// Controls whether remote avatar URLs may be fetched under the active server instance policy.
/// On private internal-egress instances, external and official avatar URLs are blocked.
@MainActor
final class InstanceAvatarGate {
  static let shared = InstanceAvatarGate()
  private var activeInstance: ServerInstance = .official()
  private var activePolicy: InstancePolicy = InstancePolicy.evaluate(instance: .official(), appVersion: "1.0.0")

  private init() {}

  func update(instance: ServerInstance, policy: InstancePolicy) {
    activeInstance = instance
    activePolicy = policy
  }

  func allows(_ url: URL) -> Bool {
    InstanceEgressGuard.evaluateAvatarRequest(url: url, instance: activeInstance, policy: activePolicy).isAllowed
  }
}

/// The account's round picture: its own (cached in memory and on disk), a neutral placeholder
/// during a first load, else its initial on the kit's slate gradient or a person while signed out.
struct AccountAvatar: View {
  var name: String?
  var url: URL?
  var size: CGFloat = 36
  /// Explicit account id for cache partitioning; inferred automatically from the signed-in
  /// account when `remote` is false and the URL matches.
  var accountId: String? = nil
  /// Set for public non-account avatars (such as GitHub pull request authors).
  var remote = false
  /// True while an upstream lookup (such as `git.avatarUrl`) is resolving before `url` arrives.
  var pending = false

  @Environment(AppModel.self) private var app: AppModel?
  @Environment(\.displayScale) private var displayScale

  private var cacheKey: AvatarKey? {
    let allowedURL = url.flatMap { InstanceAvatarGate.shared.allows($0) ? $0 : nil }
    let profile = app?.account.account?.profile
    return AvatarKey.resolve(
      url: allowedURL,
      accountId: accountId,
      signedInAccountId: profile?.id,
      signedInAvatarURL: profile?.avatarURL,
      remote: remote)
  }

  private var maxPixelSize: Int {
    AvatarImageDecoder.targetPixelSize(displayPoints: size, displayScale: displayScale)
  }

  var body: some View {
    AvatarPicture(key: cacheKey, pending: pending, maxPixelSize: maxPixelSize, shape: Circle()) {
      initial
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }

  private var initial: some View {
    Circle()
      .fill(
        LinearGradient(
          colors: [Color(light: 0x3B4552, dark: 0x3B4552), Color(light: 0x1A212A, dark: 0x1A212A)], startPoint: .top,
          endPoint: .bottom)
      )
      .overlay {
        if let initial = name?.trimmingCharacters(in: .whitespaces).first {
          Text(String(initial).uppercased())
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(.white)
        } else {
          Image(icon: .user).font(.system(size: size * 0.46)).foregroundStyle(.white)
        }
      }
  }
}

/// Send: gray while there is nothing to send, the blue tint once there is, and the ink Stop while
/// a turn runs with nothing typed.
struct SendButton: View {
  enum Mode { case send, stop }

  var mode: Mode = .send
  var ready = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      SendFace(face: mode == .stop ? .stop : ready ? .send : .idle)
    }
    .buttonStyle(.plain)
    .disabled(mode == .send && !ready)
    .accessibilityLabel(mode == .stop ? Text("Stop") : Text("Send"))
  }
}

/// What the send button draws (`.send`): the gray arrow, the blue one, the blue queue mark beside
/// a running turn's Stop, or the ink square of Stop. A change cross-fades in 160 ms with the icon
/// growing from 0.8.
struct SendFace: View {
  /// `sending` turns until the computer takes what was sent, where nothing else can go meanwhile.
  enum Face { case idle, send, queue, stop, sending }

  let face: Face
  /// 并排展示独立停止按钮与主发送按钮时收窄外扩点击热区，避免相邻按钮重叠误触。
  var compactHitArea = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ZStack {
      Circle().fill(ground)
      Group {
        switch face {
        case .stop:
          AskingIcon { RoundedRectangle(cornerRadius: 3, style: .continuous).frame(width: 11, height: 11) }
        case .queue: Image(icon: .queue).font(Typography.icon(16, .semibold))
        case .send, .idle: AskingIcon { Image(icon: .send).font(Typography.icon(17, .semibold)) }
        case .sending: ProgressView().controlSize(.small)
        }
      }
      .foregroundStyle(ink)
      .loadingInk(face == .idle || face == .sending ? nil : ink)
      .id(face == .stop)
      .transition(reduceMotion ? .opacity : .scale(scale: 0.8).combined(with: .opacity))
    }
    .frame(width: 34, height: 34)
    .contentShape(Circle().inset(by: compactHitArea ? -2 : -5))
    .animation(.easeOut(duration: 0.16), value: face)
  }

  private var ground: Color {
    switch face {
    case .idle, .sending: Palette.selected
    case .send, .queue: Palette.primaryBg
    case .stop: Palette.inkFill
    }
  }

  private var ink: Color {
    switch face {
    case .idle, .sending: Palette.threadFaint
    case .send, .queue: Palette.primaryInk
    case .stop: Palette.onFill
    }
  }
}

/// The same face appears over the menu glass while the button keeps its tap target.
enum PlusLabel: View {
  case composer
  case home(height: CGFloat)
  case memory
  case toolbar

  init() { self = .composer }

  var body: some View { face(covered: false) }

  @ViewBuilder func face(covered: Bool) -> some View {
    let icon = Image(icon: .plus).opacity(covered ? 0 : 1)
    switch self {
    case .composer:
      icon.font(Typography.icon(20)).foregroundStyle(Palette.threadMuted)
        .frame(width: 34, height: 34)
        .contentShape(Rectangle().inset(by: -4))
    case .home(let height):
      icon.font(Typography.icon(17)).foregroundStyle(Palette.ink3)
        .frame(width: 44, height: height).contentShape(Rectangle())
    case .memory:
      icon.font(Typography.icon(19)).frame(width: 30, height: 30).contentShape(Rectangle())
    case .toolbar:
      icon.contentShape(Rectangle())
    }
  }
}

extension View {
  /// Gives a destructive item of a system menu the red of its title. A system menu draws every
  /// icon in the tint, else the foreground style, whatever the item's role.
  func destructiveMenuIcon() -> some View { tint(.red) }
}
