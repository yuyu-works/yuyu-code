/// A resource can be opened from a project or from the team's resource list. A shared
/// resource belongs to the team, but the page opened from a project leaves with that project.
public struct TeamRoute: Hashable, Sendable {
  public enum Page: Hashable, Sendable {
    case project(String)
    /// The projects without a name, since their key is not here.
    case key(TeamProject.Key)
    case members
    case resources
    case resource(TeamResource.ID, from: String? = nil)
    case devices
    case device(String)
  }

  public let team: String
  public let page: Page

  public init(team: String, page: Page) {
    self.team = team
    self.page = page
  }

  public func isIn(_ team: String, project: String?) -> Bool {
    guard self.team == team else { return false }
    guard let project else { return true }
    switch page {
    case .project(let id): return id == project
    case .resource(let id, let from): return id.project == project || from == project
    default: return false
    }
  }

  public func resource(in current: TeamDetail?) -> TeamResource? {
    guard case .resource(let id, let from) = page, let current, current.id == team, current.ending == nil else {
      return nil
    }
    if let project = id.project, !current.projects.contains(where: { $0.id == project }) { return nil }
    if let from, !current.projects.contains(where: { $0.id == from }) { return nil }
    return current.resources.first { $0.id == id }
  }
}

/// Both a late read and a copy from an already open page need the current membership.
public struct TeamResourceRead: Sendable {
  private let route: TeamRoute
  private let value: String?

  public init?(_ route: TeamRoute, text: String?, in current: TeamDetail?) {
    guard route.resource(in: current) != nil else { return nil }
    self.route = route
    value = text
  }

  public func text(in current: TeamDetail?) -> String? {
    route.resource(in: current) == nil ? nil : value
  }

  public func copyableText(in current: TeamDetail?) -> String? {
    guard let value, !value.isEmpty, let current, current.pause == nil,
      let resource = route.resource(in: current), !resource.isWithdrawn,
      case .resource(let id, let from) = route.page
    else { return nil }
    for project in [id.project, from].compactMap({ $0 }) {
      guard let scope = current.projects.first(where: { $0.id == project }), scope.pause == nil else { return nil }
    }
    return value
  }
}
