/// Refreshing a subset evicts other sessions from RequestReader. The app-wide
/// reader therefore owns the whole set whenever one of its surfaces is visible.
public enum RequestReadOwner: Equatable, Sendable {
  case inactive, app, page

  public init(active: Bool, root: Bool, overview: Bool, drawer: Bool) {
    if !active {
      self = .inactive
    } else {
      self = root || overview || drawer ? .app : .page
    }
  }
}
