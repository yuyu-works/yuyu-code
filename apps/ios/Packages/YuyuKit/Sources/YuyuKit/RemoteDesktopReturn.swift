import Foundation

/// The center in the unlifted picture, independent of the phone's orientation and the video resolution.
public struct RemoteDesktopPosition: Equatable, Sendable {
  private var scale = 1.0
  private var center = RemoteDesktopViewport.Point(x: 0.5, y: 0.5)
  private var live: RemoteDesktopViewport?

  public init() {}

  public init(_ view: RemoteDesktopViewport, video: RemoteDesktopViewport.Size, container: RemoteDesktopViewport.Size) {
    scale = view.scale
    center = view.normalizedPoint(
      for: .init(x: container.width / 2, y: container.height / 2), videoSize: video, containerSize: container) ?? center
  }

  public var saved: Self {
    var copy = self
    copy.live = nil
    return copy
  }

  public mutating func record(
    _ view: RemoteDesktopViewport, video: RemoteDesktopViewport.Size, container: RemoteDesktopViewport.Size
  ) {
    self = Self(view, video: video, container: container)
    live = view
  }

  public func viewport(
    video: RemoteDesktopViewport.Size, container: RemoteDesktopViewport.Size, covers: RemoteDesktopViewport.Covers
  ) -> RemoteDesktopViewport {
    if var view = live {
      view.covers = covers
      view.clampPan(videoSize: video, containerSize: container)
      return view
    }
    var view = RemoteDesktopViewport(scale: scale)
    view.covers = covers
    let rect = view.videoRect(videoSize: video, containerSize: container)
    view.pan(dx: container.width / 2 - rect.x - center.x * rect.width,
      dy: container.height / 2 - rect.y - center.y * rect.height, videoSize: video, containerSize: container)
    return view
  }
}

/// Keep just the last view. Neither a sign-in nor a paired computer is retained by the viewer.
@MainActor public final class RemoteDesktopReturn {
  public typealias Picture = (display: RemoteDesktopDisplay, position: RemoteDesktopPosition, quality: RemoteDesktopQuality)
  private weak var owner: AnyObject?
  private weak var pairing: AnyObject?
  private var account: String?
  private var host: String?
  private var page: UUID?
  private var picture: Picture?
  private var expires = ContinuousClock.now

  public init() {}

  public func enter(
    _ page: UUID, account: String?, owner: AnyObject, pairing: AnyObject, host: String,
    at now: ContinuousClock.Instant = .now
  ) -> Picture? {
    if self.account != account || self.owner !== owner || self.pairing !== pairing || self.host != host || now >= expires {
      picture = nil
    }
    self.page = page
    self.account = account
    self.owner = owner
    self.pairing = pairing
    self.host = host
    return picture
  }

  public func leave(
    _ page: UUID, screen: RemoteDesktopDisplaySwitch, position: RemoteDesktopPosition,
    quality: RemoteDesktopQuality, at now: ContinuousClock.Instant = .now
  ) {
    guard self.page == page else { return }
    self.page = nil
    guard screen.renderedOnPage else { return }
    picture = screen.shown.map { ($0, position.saved, quality) }
    expires = now + .seconds(300)
  }

  public static func refreshDates(_ update: HostUpdateTracker?, now: Date = .now) -> [Date] {
    guard let start = update?.restartSession?.startedAt else { return [now] }
    let end = start.addingTimeInterval(HostUpdateTracker.defaultRestartTimeout)
    return end > now ? [now, end] : [now]
  }

  public static func waiting(
    for host: String, online: Bool, stopping: Bool, update: HostUpdateTracker?, at now: Date = .now
  ) -> String? {
    guard !online else { return nil }
    let reason: String.LocalizationValue = if stopping {
      "Yuyu Code is quitting or restarting on \(host). Remote Desktop will reconnect automatically when it’s back."
    } else if let update, update.isRestarting && !update.isRestartTimedOut(now: now) {
      "\(host) is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes."
    } else {
      "\(host) is offline. Remote Desktop will reconnect automatically when it’s back online."
    }
    return ShownLanguage.localized(reason, table: "Yuyu")
  }
}
