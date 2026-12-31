import SwiftUI

/// System swipe actions may draw only an icon. Render the short caption with the icon and keep
/// the full action name for VoiceOver. The surrounding list row stays transparent while moving.
struct HomeSwipeButton: View {
  enum Kind {
    case archive, delete, pin, unpin, read, unread

    var title: String {
      switch self {
      case .archive: String(localized: "Archive")
      case .delete: String(localized: "Delete")
      case .pin: String(localized: "Pin")
      case .unpin: String(localized: "Unpin")
      case .read: String(localized: "Read", table: "Yuyu")
      case .unread: String(localized: "Unread")
      }
    }

    var label: Text {
      switch self {
      case .read: Text("Mark as read")
      case .unread: Text("Mark as unread")
      default: Text(verbatim: title)
      }
    }

    var icon: ImageResource {
      switch self {
      case .archive: .archive
      case .delete: .trash
      case .pin: .pin
      case .unpin: .unpin
      case .read: .checkDouble
      case .unread: .inbox
      }
    }

    var tint: Color {
      switch self {
      case .archive: Palette.info
      case .delete: Palette.dangerStrong
      case .pin, .unpin: Palette.info
      case .read, .unread: Palette.control
      }
    }
  }

  let kind: Kind
  let action: () -> Void
  @Environment(\.colorScheme) private var scheme
  @Environment(\.displayScale) private var scale
  @Environment(\.dynamicTypeSize) private var typeSize

  init(_ kind: Kind, action: @escaping () -> Void) {
    self.kind = kind
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Label {
        kind.label
      } icon: {
        badge
      }
    }
    .tint(kind.tint.opacity(scheme == .dark ? 0.22 : 0.13))
    .labelStyle(.iconOnly)
    .accessibilityLabel(kind.label)
  }

  private static let images = NSCache<NSString, UIImage>()

  private var badge: Image {
    let size: CGFloat = typeSize.isAccessibilitySize ? 14 : typeSize > .large ? 12 : 11
    let key = "\(kind):\(kind.title):\(scheme):\(scale):\(size):\(kind.tint)" as NSString
    if let cached = Self.images.object(forKey: key) { return Image(uiImage: cached).renderingMode(.original) }
    // Let the system draw the background outside the clipped swipe icon.
    let content = VStack(spacing: 2) {
      Image(icon: kind.icon).font(.system(size: 18))
      Text(verbatim: kind.title).font(.system(size: size, weight: .medium)).lineLimit(1).minimumScaleFactor(0.75)
    }
    .foregroundStyle(kind.tint)
    .environment(\.colorScheme, scheme)
    let renderer = ImageRenderer(content: content)
    renderer.proposedSize = ProposedViewSize(width: 44, height: nil)
    renderer.scale = scale
    guard let image = renderer.uiImage?.withRenderingMode(.alwaysOriginal) else { return Image(icon: kind.icon) }
    Self.images.setObject(image, forKey: key)
    return Image(uiImage: image).renderingMode(.original)
  }
}
