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

/// Sound belongs to the full-screen viewer. A failed or cancelled listen never ends the picture.
@MainActor @Observable public final class RemoteDesktopAudioListener {
  public private(set) var visible = false
  public var selected: Bool { visible && wanted && !channelEnded }
  @ObservationIgnored public var onFailure: ((RemoteDesktopAudioFailure) -> Void)?
  @ObservationIgnored var callInProgress: (() -> Bool)?
  @ObservationIgnored public var beginPlayback: (() -> Bool)?
  @ObservationIgnored public var endPlayback: (() -> Void)?

  private let defaults: UserDefaults
  private let key: String
  private let buffer: RemoteDesktopAudioBuffer?
  var bufferedFrames: Int { buffer?.bufferedFrames ?? 0 }
  private let retryDelay: Duration
  private var wanted: Bool
  private var channelEnded = false
  private var active = true
  private var speaking = false
  private enum Interruption { case none, waiting, recheck, resumed }
  private var interruption = Interruption.none
  private var playing = false
  @ObservationIgnored private weak var session: RemoteDesktopBinarySession?
  @ObservationIgnored private var viewerID: String?
  @ObservationIgnored private var reader: Task<Void, Never>?
  @ObservationIgnored private var clock: Task<Void, Never>?

  public init(
    hostID: String, defaults: UserDefaults = .standard, decoder: (any RemoteDesktopAudioDecoding)?,
    player: any RemoteDesktopAudioPlaying, retryDelay: Duration = .seconds(1)
  ) {
    self.defaults = defaults
    key = "remoteDesktop.sound." + hostID
    wanted = defaults.bool(forKey: key)
    buffer = decoder.map { RemoteDesktopAudioBuffer(decoder: $0, player: player) }
    self.retryDelay = retryDelay
  }

  isolated deinit { stop() }

  /// Called at both session.ready and video acknowledgement, in either order.
  public func update(session next: RemoteDesktopBinarySession?) {
    let id = next?.audioPath?.viewerId
    guard session !== next || viewerID != id else { return }
    stop()
    session = next
    viewerID = id
    channelEnded = false
    visible = buffer != nil && id != nil
    reconcile()
  }

  public func toggle() {
    guard visible else { return }
    choose(!selected)
  }

  private func choose(_ enabled: Bool) {
    if enabled, interruption == .waiting { interruption = .recheck }
    wanted = enabled
    channelEnded = false
    defaults.set(enabled, forKey: key)
    reconcile()
  }

  public func headphonesRemoved() {
    choose(false)
  }

  public func setActive(_ active: Bool) {
    guard self.active != active else { return }
    self.active = active
    if active, interruption == .waiting { interruption = .recheck }
    reconcile()
  }

  public func setSpeaking(_ speaking: Bool) {
    self.speaking = speaking
    reconcile()
  }

  /// Another player in this app took the session. Keep the saved choice for the next visit.
  public func preempted() {
    wanted = false
    reconcile()
  }

  public func interruptionBegan() {
    interruption = .waiting
    reconcile()
  }

  public func interruptionEnded(shouldResume: Bool) {
    guard interruption != .none else { return }
    interruption = .none
    if !shouldResume { wanted = false }
    reconcile()
  }

  private func reconcile() {
    guard selected, active, !speaking, interruption != .waiting else { return stop() }
    if reader == nil { listen(retry: false) }
  }

  private func stop() {
    guard let reader else { return }
    reader.cancel()
    self.reader = nil
    session?.stopAudio()
    clock?.cancel()
    clock = nil
    buffer?.reset()
    if playing {
      playing = false
      endPlayback?()
    }
  }

  /// An interruption can outlive its notification pair. Only a foreground transition or an
  /// explicit tap can request a recheck. Wait for the current viewer and the microphone first.
  private func prepareOpen() -> Bool {
    guard callInProgress?() != true else {
      interruptionBegan()
      return false
    }
    if interruption == .recheck || interruption == .resumed {
      guard activatePlayback() else { return false }
      // A delayed end notification can still forbid automatic playback.
      interruption = .resumed
    }
    return true
  }

  private func activatePlayback() -> Bool {
    guard callInProgress?() != true, beginPlayback?() ?? (interruption == .none) else {
      // System contention isn't a capture failure. Keep the saved choice and don't retry on a timer.
      if !Task.isCancelled { interruptionBegan() }
      return false
    }
    guard !Task.isCancelled else {
      endPlayback?()
      return false
    }
    playing = true
    return true
  }

  private func listen(retry: Bool) {
    guard let session, let viewerID, let buffer else { return }
    reader = Task { [weak self, retryDelay] in
      if retry {
        do { try await Task.sleep(for: retryDelay) } catch { return }
      }
      guard !Task.isCancelled, self?.prepareOpen() == true else { return }
      let stream: MuxStream
      do {
        stream = try await session.openAudio(for: viewerID)
      } catch {
        guard !Task.isCancelled else { return }
        let code = (error as? HostRequestError)?.code
        self?.finished(code.flatMap(RemoteDesktopAudioFailure.init(rawValue:)), retry: retry)
        return
      }
      guard !Task.isCancelled, self != nil else { return stream.cancel() }
      guard session.audioPath?.viewerId == viewerID else {
        self?.stop()
        return
      }
      if self?.playing != true {
        guard self?.activatePlayback() == true else { return }
      } else if self?.callInProgress?() == true {
        self?.interruptionBegan()
        return
      }
      let start = ContinuousClock.now
      for await event in stream.events {
        guard !Task.isCancelled, let self else { return }
        switch event {
        case .data(let bytes):
          stream.consume(bytes.count)
          do {
            try buffer.receive(bytes, atMs: Int64((ContinuousClock.now - start) / .milliseconds(1)))
            startClock(retry: retry)
          } catch {
            return finished(.failed, retry: retry)
          }
        case .end: return finished(nil, retry: retry)
        case .closed(let error):
          return finished(error.flatMap { RemoteDesktopAudioFailure(rawValue: $0.code) }, retry: retry)
        }
      }
    }
  }

  private func startClock(retry: Bool) {
    guard clock == nil, let buffer, buffer.canPlay else { return }
    clock = Task { [weak self] in
      var next = ContinuousClock.now
      while !Task.isCancelled {
        next += .milliseconds(20)
        do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
        guard !Task.isCancelled, let self else { return }
        do { try buffer.tick() } catch { return finished(.failed, retry: retry) }
        if !buffer.canPlay {
          self.clock = nil
          return
        }
        // Never burst through missed ticks after the app has been busy.
        if next + .milliseconds(20) <= .now { next = .now }
      }
    }
  }

  private func finished(_ failure: RemoteDesktopAudioFailure?, retry: Bool) {
    stop()
    // Loss of the entire lane is handled by the picture's reconnect. Keep the listener's choice.
    guard let viewerID, session?.audioPath?.viewerId == viewerID else { return }
    // The computer may close sound before closing video and control. This ends just this listen.
    guard let failure else {
      channelEnded = true
      return
    }
    if failure == .failed && !retry { return listen(retry: true) }
    choose(false)
    onFailure?(failure)
  }
}
