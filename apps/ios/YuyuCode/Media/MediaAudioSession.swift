import AVFoundation
import Foundation
import YuyuKit

/// Coordinates iOS `AVAudioSession` configuration and deactivation across voice clips, video
/// playback, system interruptions, route changes, and foreground notification cues.
final class MediaAudioSessionCoordinator {
  static let shared = MediaAudioSessionCoordinator()

  private var state = MediaAudioSessionState()
  private var preemptHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var interruptionBeganHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var interruptionEndedHandlers: [MediaAudioPlaybackOwner: (Bool) -> Void] = [:]
  private var routeUnavailableHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var voiceHandlers: [MediaAudioPlaybackOwner: (Bool) -> Void] = [:]
  private var restoreDisconnectPolicy = false
  private var observers: [NSObjectProtocol] = []

  var hasActivePlayback: Bool {
    state.hasActivePlayback
  }

  private init() {
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(
        forName: AVAudioSession.interruptionNotification,
        object: AVAudioSession.sharedInstance(),
        queue: .main
      ) { [weak self] notification in
        let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        let rawOptions = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
        let reason = notification.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt
        MainActor.assumeIsolated {
          self?.handleInterruption(rawType: rawType, rawOptions: rawOptions, reason: reason)
        }
      })
    observers.append(
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification,
        object: AVAudioSession.sharedInstance(),
        queue: .main
      ) { [weak self] notification in
        let rawReason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        MainActor.assumeIsolated {
          self?.handleRouteChange(rawReason: rawReason)
        }
      })
  }

  /// Registers interruption and route-change callbacks for a playback controller such as `AudioPlayback`.
  func registerLifecycleHandlers(
    for owner: MediaAudioPlaybackOwner,
    onInterruptionBegan: @escaping () -> Void,
    onInterruptionEnded: @escaping (_ shouldResume: Bool) -> Void,
    onRouteOldDeviceUnavailable: @escaping () -> Void
  ) {
    interruptionBeganHandlers[owner] = onInterruptionBegan
    interruptionEndedHandlers[owner] = onInterruptionEnded
    routeUnavailableHandlers[owner] = onRouteOldDeviceUnavailable
  }

  func registerDesktop(_ sound: RemoteDesktopAudioListener, owner: MediaAudioPlaybackOwner) {
    // While suspended the app might not hear a disconnect notification at all.
    var avoidSpeakerOnResume = false
    registerLifecycleHandlers(
      for: owner,
      onInterruptionBegan: { [weak sound] in sound?.interruptionBegan() },
      onInterruptionEnded: { [weak sound] in sound?.interruptionEnded(shouldResume: $0) },
      onRouteOldDeviceUnavailable: { [weak sound] in
        sound?.headphonesRemoved()
        avoidSpeakerOnResume = false
      })
    voiceHandlers[owner] = { [weak sound] in sound?.setSpeaking($0) }
    sound.setSpeaking(VoiceInputController.holdsAudioSession)
    sound.beginPlayback = { [weak self, weak sound] in
      if VoiceInputController.holdsAudioSession {
        sound?.setSpeaking(true)
        return false
      }
      guard let self, beginPlayback(for: owner, onPreempt: { [weak sound] in sound?.preempted() })
      else { return false }
      let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
      if avoidSpeakerOnResume && outputs.contains(where: { $0.portType == .builtInSpeaker }) {
        avoidSpeakerOnResume = false
        sound?.headphonesRemoved()
        endPlayback(for: owner)
        return false
      }
      return true
    }
    sound.endPlayback = { [weak self, weak sound] in
      avoidSpeakerOnResume = sound?.selected == true && AVAudioSession.sharedInstance().currentRoute.outputs.contains {
        [.headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE].contains($0.portType)
      }
      self?.endPlayback(for: owner)
    }
  }

  func unregisterDesktop(_ owner: MediaAudioPlaybackOwner) {
    interruptionBeganHandlers[owner] = nil
    interruptionEndedHandlers[owner] = nil
    routeUnavailableHandlers[owner] = nil
    voiceHandlers[owner] = nil
  }

  /// Stop the desktop before the microphone opens, even when no category notification arrives.
  func voiceInputChanged(_ active: Bool) {
    for handler in voiceHandlers.values { handler(active) }
  }

  /// Marks `owner` as actively playing, activates `.playback` for its preferred mode, and preempts
  /// any other active foreground playback owner so voice clips and videos do not overlap.
  /// Returns false if voice input is using the microphone.
  func beginPlayback(for owner: MediaAudioPlaybackOwner, onPreempt: (() -> Void)? = nil) -> Bool {
    guard !VoiceInputController.holdsAudioSession else {
      yieldToVoiceInput()
      return false
    }
    let othersToPreempt = state.activeOwners.filter { $0 != owner }.compactMap { preemptHandlers[$0] }
    if let onPreempt {
      preemptHandlers[owner] = onPreempt
    }
    let action = state.beginPlayback(for: owner)
    guard apply(action) else {
      endPlayback(for: owner)
      return false
    }
    for preempt in othersToPreempt {
      preempt()
    }
    return true
  }

  private func yieldToVoiceInput() {
    for owner in state.yieldToVoiceInput() {
      preemptHandlers.removeValue(forKey: owner)?()
    }
  }

  /// Marks `owner` as paused, finished, failed, or stopped, deactivating `AVAudioSession` with
  /// `.notifyOthersOnDeactivation` once no active playback owner remains.
  func endPlayback(for owner: MediaAudioPlaybackOwner) {
    preemptHandlers.removeValue(forKey: owner)
    let action = state.endPlayback(for: owner)
    apply(action)
  }

  /// Configures `.ambient` (`[.mixWithOthers]`) for foreground notification cues only when no
  /// voice clip or video is actively holding a `.playback` session.
  func prepareAmbientCue() {
    apply(state.actionForAmbientCue())
  }

  private func handleInterruption(rawType: UInt?, rawOptions: UInt?, reason: UInt?) {
    guard let rawType, let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
    switch type {
    case .began:
      if !voiceHandlers.isEmpty, reason == AVAudioSession.InterruptionReason.routeDisconnected.rawValue {
        // A disconnect may have no matching interruption end. Require a new tap.
        handleRouteChange(rawReason: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue)
        return
      }
      preemptHandlers.removeAll()
      let action = state.handleInterruptionBegan()
      apply(action)
      for handler in interruptionBeganHandlers.values {
        handler()
      }
    case .ended:
      let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions ?? 0)
      let shouldResume = options.contains(.shouldResume)
      for handler in interruptionEndedHandlers.values {
        handler(shouldResume)
      }
    @unknown default:
      break
    }
  }

  private func handleRouteChange(rawReason: UInt?) {
    guard let rawReason, let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason) else { return }
    if reason == .categoryChange {
      // setCategory can notify before the recorder has finished activating the session.
      Task { @MainActor [weak self] in
        if VoiceInputController.holdsAudioSession { self?.yieldToVoiceInput() }
      }
      return
    }
    guard reason == .oldDeviceUnavailable else { return }
    for handler in routeUnavailableHandlers.values {
      handler()
    }
  }

  @discardableResult
  private func apply(_ action: MediaAudioSessionAction) -> Bool {
    // Playback notifications can arrive after voice input has taken over the shared session.
    guard !VoiceInputController.holdsAudioSession else { return false }
    let session = AVAudioSession.sharedInstance()
    if restoreDisconnectPolicy, state.activeMode != .mixWithOthers {
      try? session.setPrefersInterruptionOnRouteDisconnect(false)
      restoreDisconnectPolicy = false
    }
    switch action {
    case .none:
      break
    case .activatePlayback(mode: .mixWithOthers):
      do {
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        // Stop output in the system before a route notification can reach the main thread.
        if !session.prefersInterruptionOnRouteDisconnect {
          try session.setPrefersInterruptionOnRouteDisconnect(true)
          restoreDisconnectPolicy = true
        }
        try session.setActive(true)
      } catch {
        return false
      }
    case .activatePlayback(let mode):
      let avMode: AVAudioSession.Mode = mode == .moviePlayback ? .moviePlayback : .default
      try? session.setCategory(.playback, mode: avMode)
      try? session.setActive(true)
    case .deactivate:
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    case .configureAmbient:
      try? session.setCategory(.ambient, options: [.mixWithOthers])
    }
    return true
  }
}
