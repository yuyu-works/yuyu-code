#if canImport(UIKit)
  import LinkPresentation
  import UIKit
  import UniformTypeIdentifiers

  /// UIKit can request any of these callbacks from an item provider's background queue.
  /// Keep the file lease with the source and build fresh, address-free metadata for each request.
  public nonisolated final class ArtifactActivityItem: NSObject, UIActivityItemSource, Sendable {
    private let file: ArtifactShareFile
    private let typeIdentifier: String
    private let image: UIImage?

    @MainActor public init(_ file: ArtifactShareFile) {
      self.file = file
      typeIdentifier = file.type.identifier
      image = file.thumbnail.flatMap { UIImage(data: $0) }
      super.init()
    }

    public func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
      file.url
    }

    public func activityViewController(
      _ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?
    ) -> Any? { file.url }

    public func activityViewController(
      _ activityViewController: UIActivityViewController,
      dataTypeIdentifierForActivityType activityType: UIActivity.ActivityType?
    ) -> String { typeIdentifier }

    public func activityViewController(
      _ activityViewController: UIActivityViewController, subjectForActivityType activityType: UIActivity.ActivityType?
    ) -> String { file.title }

    public func activityViewController(
      _ activityViewController: UIActivityViewController,
      thumbnailImageForActivityType activityType: UIActivity.ActivityType?,
      suggestedSize size: CGSize
    ) -> UIImage? { image }

    public func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController)
      -> LPLinkMetadata?
    {
      let metadata = LPLinkMetadata()
      metadata.title = file.title
      if let image {
        metadata.imageProvider = NSItemProvider(object: image)
        metadata.iconProvider = metadata.imageProvider
      }
      return metadata
    }
  }
#endif
