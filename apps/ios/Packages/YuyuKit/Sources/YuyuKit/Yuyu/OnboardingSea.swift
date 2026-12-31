import CoreGraphics

/// One of the 3:2 sea illustrations behind the onboarding steps.
///
/// Each scene keeps its boat (or fleet) whole inside the stage on every screen size and never lets
/// the background show through its edges.
public enum OnboardingSea: String, CaseIterable, Sendable, Hashable {
  /// Orange-sail paper boat with a distant island lighthouse (Welcome).
  case arrive
  /// Lighthouse beaming toward a white sailboat (Choose how to connect).
  case light
  /// Open sea with a small far lighthouse (steps carrying a paper sheet or cards).
  case calm
  /// Five boats entering harbor with the orange sail near center (Computer added).
  case harbor

  /// Aspect ratio of every 1800 x 1200 sea asset.
  public static let aspectRatio: CGFloat = 1.5

  /// The asset catalog imageset name under `Assets.xcassets/Onboarding`.
  public var assetName: String {
    switch self {
    case .arrive: "OnboardingSeaArrive"
    case .light: "OnboardingSeaLight"
    case .calm: "OnboardingSeaCalm"
    case .harbor: "OnboardingSeaHarbor"
    }
  }

  /// Positioned image bounds in the stage's top-left coordinate space.
  public struct Placement: Equatable, Hashable, Sendable {
    public let x: CGFloat
    public let y: CGFloat
    public let width: CGFloat
    public let height: CGFloat

    public static let zero = Placement(x: 0, y: 0, width: 0, height: 0)

    public init(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
      self.x = x
      self.y = y
      self.width = width
      self.height = height
    }

    public var midX: CGFloat { x + width / 2 }
    public var midY: CGFloat { y + height / 2 }
  }

  /// Computes the cover frame for this 3:2 illustration inside `size`.
  public func placement(in size: CGSize) -> Placement {
    guard size.width > 0, size.height > 0 else { return .zero }
    let width: CGFloat
    let height: CGFloat
    let x: CGFloat
    let y: CGFloat

    switch self {
    case .arrive:
      width = max(size.width, size.height * Self.aspectRatio)
      height = width / Self.aspectRatio
      x = Self.clamp(size.width * 0.50 - width * 0.663, min: size.width - width, max: 0)
      y = Self.clamp(size.height * 0.58 - height * 0.56, min: size.height - height, max: 0)
    case .light:
      width = max(size.width * 1.72, size.height * Self.aspectRatio)
      height = width / Self.aspectRatio
      x = Self.clamp(size.width * 0.59 - width * 0.38, min: size.width - width, max: 0)
      y = Self.clamp(size.height * 0.65 - height * 0.57, min: size.height - height, max: 0)
    case .calm:
      width = max(size.width, size.height * Self.aspectRatio)
      height = width / Self.aspectRatio
      x = 0
      y = Self.clamp((size.height - height) * 0.5, min: size.height - height, max: 0)
    case .harbor:
      width = max(size.width * 1.667, size.height * Self.aspectRatio)
      height = width / Self.aspectRatio
      x = Self.clamp(size.width * 0.49 - width * 0.305, min: size.width - width, max: 0)
      y = Self.clamp(size.height * 0.51 - height * 0.55, min: size.height - height, max: 0)
    }

    return Placement(x: x, y: y, width: width, height: height)
  }

  private static func clamp(_ value: CGFloat, min lower: CGFloat, max upper: CGFloat) -> CGFloat {
    Swift.min(Swift.max(value, lower), upper)
  }
}

/// Every onboarding stage page and the sea illustration assigned to it.
public enum OnboardingSeaPage: String, CaseIterable, Sendable, Hashable {
  case welcome
  case choose
  case signIn
  case deviceLimit
  case computers
  case install
  case notifications
  case localNetwork
  case scan
  case addedHost

  public var sea: OnboardingSea {
    switch self {
    case .welcome: .arrive
    case .choose: .light
    case .signIn, .deviceLimit, .computers, .install, .notifications, .localNetwork, .scan: .calm
    case .addedHost: .harbor
    }
  }
}
