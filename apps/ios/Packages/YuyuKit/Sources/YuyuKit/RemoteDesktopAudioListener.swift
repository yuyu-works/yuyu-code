import Foundation
import Observation

public enum RemoteDesktopAudioFailure: String, Sendable {
  case unsupported = "audio_unsupported"
  case denied = "audio_denied"
  case failed = "audio_failed"

  public var message: String.LocalizationValue {
    switch self {
    case .unsupported: "This computer can't share its sound"
    case .denied: "Allow audio recording in that computer's system settings"
    case .failed: "The sound stopped. Tap to try again"
    }
  }
}

/// App Lock publishes changes synchronously. Each desktop additionally requires its own
/// window to be active, even when another window keeps the app in the foreground.
@MainActor public final class RemoteDesktopAudioAccess {
  fileprivate private(set) var allowed = false
  fileprivate var observers: [ObjectIdentifier: () -> Void] = [:]

  public init() {}

  public func update(_ lock: AppLockState, unlocking: Bool) {
    // A positive lock delay isn't settled until the app has finished returning to active.
    let next = lock.phase == .active && lock.canProcessShares && !unlocking
    guard next != allowed else { return }
    allowed = next
    for notify in observers.values { notify() }
  }
}

/// Sound belongs to the full-screen viewer. A failed or cancelled listen never ends the picture.
@MainActor @Observable public final class RemoteDesktopAudioListener {
  public private(set) var visible = false
  public var selected: Bool { visible && wanted && !channelEnded }
  public private(set) var muteThere: RemoteDesktopMuteThere
  @ObservationIgnored public var onFailure: ((RemoteDesktopAudioFailure) -> Void)?
  @ObservationIgnored public var onMuteNotice: ((RemoteDesktopMuteThere.Notice) -> Void)?
  @ObservationIgnored var callInProgress: (() -> Bool)?
  @ObservationIgnored var otherAudioActive: (() -> Bool)?
  @ObservationIgnored var sleepForRecheck = RemoteDesktopWatchdogClock.continuous.sleep
  @ObservationIgnored var beginPlayback: (() -> MediaAudioPlaybackCoordinator.Activation)?
  @ObservationIgnored public var endPlayback: (() -> Void)?

  private let defaults: UserDefaults
  private let key: String
  private let muteKey: String
  private let buffer: RemoteDesktopAudioBuffer?
  var bufferedFrames: Int { buffer?.bufferedFrames ?? 0 }
  private let retryDelay: Duration
  private var wanted: Bool
  private var channelEnded = false
  private let access: RemoteDesktopAudioAccess
  private var windowActive = false
  private var active = false
  private var suspended = false
  private enum Interruption { case none, waiting, busy, recheck }
  private var interruption = Interruption.none
  private var playing = false
  @ObservationIgnored private weak var session: RemoteDesktopBinarySession?
  @ObservationIgnored private var viewerID: String?
  @ObservationIgnored private var retryAt: ContinuousClock.Instant?
  @ObservationIgnored private var reader: Task<Void, Never>?
  @ObservationIgnored private var clock: Task<Void, Never>?

  public init(
    hostID: String, access: RemoteDesktopAudioAccess, defaults: UserDefaults = .standard,
    decoder: (any RemoteDesktopAudioDecoding)?,
    player: any RemoteDesktopAudioPlaying, retryDelay: Duration = .seconds(1)
  ) {
    self.access = access
    self.defaults = defaults
    key = "remoteDesktop.sound." + hostID
    wanted = defaults.bool(forKey: key)
    muteKey = "remoteDesktop.muteThere." + hostID
    muteThere = RemoteDesktopMuteThere(saved: defaults.bool(forKey: muteKey))
    buffer = decoder.map { RemoteDesktopAudioBuffer(decoder: $0, player: player) }
    self.retryDelay = retryDelay
    access.observers[ObjectIdentifier(self)] = { [weak self] in self?.refreshAccess() }
  }

  isolated deinit {
    access.observers[ObjectIdentifier(self)] = nil
    stop()
  }

  /// Called at both session.ready and video acknowledgement, in either order.
  public func update(session next: RemoteDesktopBinarySession?) {
    let id = next?.audioPath?.viewerId
    guard session !== next || viewerID != id else { return }
    stop()
    session = next
    viewerID = id
    channelEnded = false
    retryAt = nil
    visible = buffer != nil && id != nil
    changeMute { $0.connect(offered: visible && next?.offersMute == true) }
    reconcile()
  }

  /// Whether this phone controls the computer, which it must to mute it.
  public func setControls(_ controls: Bool) { changeMute { $0.control(controls) } }

  public func toggleMute() { changeMute { $0.toggle() } }

  public func receive(_ status: RemoteDesktopMuteThere.Status) { changeMute { $0.receive(status) } }

  private func changeMute(_ change: (inout RemoteDesktopMuteThere) -> RemoteDesktopMuteThere.Step) {
    var next = muteThere
    let step = change(&next)
    if next != muteThere { muteThere = next }
    if let save = step.save { defaults.set(save, forKey: muteKey) }
    if let on = step.send { session?.send(.audioMute(on: on)) }
    if let notice = step.notice { onMuteNotice?(notice) }
  }

  public func toggle() {
    guard visible else { return }
    choose(!selected)
  }

  private func choose(_ enabled: Bool) {
    if enabled, interruption != .none { interruption = .recheck }
    wanted = enabled
    channelEnded = false
    retryAt = nil
    defaults.set(enabled, forKey: key)
    reconcile()
  }

  public func headphonesRemoved() {
    choose(false)
  }

  public func setWindowActive(_ active: Bool) {
    windowActive = active
    refreshAccess()
  }

  private func refreshAccess() {
    let active = windowActive && access.allowed
    guard self.active != active else { return }
    self.active = active
    if active, interruption != .none { interruption = .recheck }
    reconcile()
  }

  func setSuspended(_ suspended: Bool) {
    guard self.suspended != suspended else { return }
    self.suspended = suspended
    reconcile()
  }

  /// Another player in this app took the session. Keep the saved choice for the next visit.
  public func preempted() {
    wanted = false
    reconcile()
  }

  public func interruptionBegan() {
    interruption = selected && otherAudioActive?() == true ? .busy : .waiting
    stop()
    if interruption == .busy { reconcile() }
  }

  public func interruptionEnded(shouldResume: Bool) {
    guard interruption != .none else { return }
    if shouldResume { return playbackAvailable() }
    interruption = .none
    wanted = false
    reconcile()
  }

  func playbackAvailable() {
    guard interruption == .waiting || interruption == .busy else { return }
    interruption = .recheck
    reconcile()
  }

  private func reconcile() {
    guard selected, active, !suspended, interruption != .waiting else { return stop() }
    guard reader == nil else { return }
    clock?.cancel()
    clock = nil
    if interruption == .busy {
      // Background music can continue after the system allows mixing again.
      clock = Task { [weak self, sleepForRecheck] in
        do { try await sleepForRecheck(.seconds(3)) } catch { return }
        guard !Task.isCancelled else { return }
        self?.playbackAvailable()
      }
    } else {
      listen()
    }
  }

  private func stop() {
    clock?.cancel()
    clock = nil
    guard let reader else { return }
    reader.cancel()
    self.reader = nil
    session?.stopAudio()
    changeMute { $0.listen(false) }
    buffer?.reset()
    if playing {
      playing = false
      endPlayback?()
    }
  }

  private func canListen(to viewerID: String) -> Bool {
    guard active, session?.audioPath?.viewerId == viewerID else {
      stop()
      return false
    }
    if callInProgress?() != true { return true }
    interruptionBegan()
    return false
  }

  private func activatePlayback() -> Bool {
    let result = beginPlayback?() ?? .success
    guard !Task.isCancelled else {
      if result == .success { endPlayback?() }
      return false
    }
    switch result {
    case .busy:
      stop()
      interruption = .busy
      reconcile()
      return false
    case .failed:
      finished(.failed)
      return false
    case .success:
      playing = true
      return true
    }
  }

  private func listen() {
    guard let session, let viewerID, let buffer else { return }
    reader = Task { [weak self, retryAt] in
      if let retryAt {
        do { try await Task.sleep(until: retryAt, clock: .continuous) } catch { return }
      }
      guard !Task.isCancelled, self?.canListen(to: viewerID) == true else { return }
      // Keep accepting a delayed refusal even after a successful foreground recheck.
      if self?.interruption == .recheck, self?.activatePlayback() != true { return }
      let stream: MuxStream
      do {
        stream = try await session.openAudio(for: viewerID)
      } catch {
        guard !Task.isCancelled else { return }
        let code = (error as? HostRequestError)?.code
        self?.finished(code.flatMap(RemoteDesktopAudioFailure.init(rawValue:)))
        return
      }
      guard !Task.isCancelled, self?.canListen(to: viewerID) == true else { return stream.cancel() }
      if self?.playing != true, self?.activatePlayback() != true { return }
      self?.changeMute { $0.listen(true) }
      let start = ContinuousClock.now
      for await event in stream.events {
        guard !Task.isCancelled, let self, self.active else { return }
        switch event {
        case .data(let bytes):
          stream.consume(bytes.count)
          do {
            try buffer.receive(bytes, atMs: Int64((ContinuousClock.now - start) / .milliseconds(1)))
            startClock()
          } catch {
            return finished(.failed)
          }
        case .end: return finished(nil)
        case .closed(let error):
          return finished(error.flatMap { RemoteDesktopAudioFailure(rawValue: $0.code) })
        }
      }
    }
  }

  private func startClock() {
    guard clock == nil, let buffer, buffer.canPlay else { return }
    clock = Task { [weak self] in
      var next = ContinuousClock.now
      while !Task.isCancelled {
        next += .milliseconds(20)
        do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
        guard !Task.isCancelled, let self, self.active else { return }
        do { try buffer.tick() } catch { return finished(.failed) }
        if !buffer.canPlay {
          self.clock = nil
          return
        }
        // Never burst through missed ticks after the app has been busy.
        if next + .milliseconds(20) <= .now { next = .now }
      }
    }
  }

  private func finished(_ failure: RemoteDesktopAudioFailure?) {
    stop()
    // Loss of the entire lane is handled by the picture's reconnect. Keep the listener's choice.
    guard let viewerID, session?.audioPath?.viewerId == viewerID else { return }
    // The computer may close sound before closing video and control. This ends just this listen.
    guard let failure else {
      channelEnded = true
      return
    }
    if failure == .failed && retryAt == nil {
      retryAt = .now + retryDelay
      return listen()
    }
    choose(false)
    onFailure?(failure)
  }
}
