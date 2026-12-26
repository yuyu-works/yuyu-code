import Foundation
import WebKit

/// The scheme requests of a single web view. A stopped task throws an Objective-C exception
/// on its next callback, even if WebKit stopped it synchronously inside the previous one.
@MainActor
public final class ArtifactPageRequests {
  private var loads: [ObjectIdentifier: Load] = [:]
  public private(set) var invalidated = false
  public var hasPendingLoads: Bool { !loads.isEmpty }

  public init() {}

  public func start(_ task: any WKURLSchemeTask) -> Load? {
    guard !invalidated else { return nil }
    let load = Load(task, page: self)
    loads[ObjectIdentifier(task)] = load
    return load
  }

  public func stop(_ task: any WKURLSchemeTask) {
    loads.removeValue(forKey: ObjectIdentifier(task))?.cancel()
  }

  /// Detach all tasks before cancelling any of them. Cancellation can call back into the handler.
  @discardableResult
  public func invalidate() -> Bool {
    guard !invalidated else { return false }
    invalidated = true
    let pending = loads.values
    loads.removeAll()
    for load in pending { load.cancel() }
    return true
  }

  @MainActor
  public final class Load {
    private weak var page: ArtifactPageRequests?
    private var task: (any WKURLSchemeTask)?
    public var work: Task<Void, Never>?
    public var onStop: (() -> Void)?

    fileprivate init(_ task: any WKURLSchemeTask, page: ArtifactPageRequests) {
      self.task = task
      self.page = page
    }

    public var url: URL? { active ? task?.request.url : nil }
    public var active: Bool { task != nil && page?.invalidated == false }

    fileprivate func cancel() {
      task = nil
      work?.cancel()
      work = nil
      let stop = onStop
      onStop = nil
      stop?()
    }

    public func respond(_ response: URLResponse, data: Data) {
      if open(response) { write(data, last: true) }
    }

    public func open(_ response: URLResponse) -> Bool {
      guard active else { return false }
      task?.didReceive(response)
      return active
    }

    public func write(_ data: Data, last: Bool) {
      guard active, let task else { return }
      task.didReceive(data)
      guard last, active else { return }
      page?.loads.removeValue(forKey: ObjectIdentifier(task))
      self.task = nil
      work = nil
      onStop = nil
      task.didFinish()
    }
  }
}
