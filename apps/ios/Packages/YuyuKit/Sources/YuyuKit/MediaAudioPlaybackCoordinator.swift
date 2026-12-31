/// Foreground playback ownership and lifecycle dispatch. The app supplies the system operations.
@MainActor public final class MediaAudioPlaybackCoordinator {
  public enum Output { case headphones, speaker, other }

  private let microphoneInUse: () -> Bool
  private let callInProgress: () -> Bool
  private let output: () -> Output
  private let configure: (MediaAudioSessionAction, MediaAudioSessionMode?) -> Bool
  private var state = MediaAudioSessionState()
  private var preemptHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var interruptionBeganHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var interruptionEndedHandlers: [MediaAudioPlaybackOwner: (Bool) -> Void] = [:]
  private var routeUnavailableHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var voiceHandlers: [MediaAudioPlaybackOwner: (Bool) -> Void] = [:]

  public init(
    microphoneInUse: @escaping () -> Bool, callInProgress: @escaping () -> Bool,
    output: @escaping () -> Output,
    apply: @escaping (MediaAudioSessionAction, MediaAudioSessionMode?) -> Bool
  ) {
    self.microphoneInUse = microphoneInUse
    self.callInProgress = callInProgress
    self.output = output
    self.configure = apply
  }

  @discardableResult private func apply(_ action: MediaAudioSessionAction) -> Bool {
    configure(action, state.activeMode)
  }

  public var hasActivePlayback: Bool { state.hasActivePlayback }
  public var hasDesktop: Bool { !voiceHandlers.isEmpty }

  /// Registers interruption and route-change callbacks for a playback controller such as `AudioPlayback`.
  public func registerLifecycleHandlers(
    for owner: MediaAudioPlaybackOwner,
    onInterruptionBegan: @escaping () -> Void,
    onInterruptionEnded: @escaping (_ shouldResume: Bool) -> Void,
    onRouteOldDeviceUnavailable: @escaping () -> Void
  ) {
    interruptionBeganHandlers[owner] = onInterruptionBegan
    interruptionEndedHandlers[owner] = onInterruptionEnded
    routeUnavailableHandlers[owner] = onRouteOldDeviceUnavailable
  }

  public func registerDesktop(_ sound: RemoteDesktopAudioListener, owner: MediaAudioPlaybackOwner) {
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
    sound.setSpeaking(microphoneInUse())
    sound.callInProgress = callInProgress
    sound.beginPlayback = { [weak self, weak sound] in
      guard let self else { return false }
      if microphoneInUse() {
        sound?.setSpeaking(true)
        return false
      }
      guard beginPlayback(for: owner, onPreempt: { [weak sound] in sound?.preempted() })
      else { return false }
      if avoidSpeakerOnResume && output() == .speaker {
        avoidSpeakerOnResume = false
        sound?.headphonesRemoved()
        endPlayback(for: owner)
        return false
      }
      return true
    }
    sound.endPlayback = { [weak self, weak sound] in
      avoidSpeakerOnResume = sound?.selected == true && self?.output() == .headphones
      self?.endPlayback(for: owner)
    }
  }

  public func unregisterDesktop(_ owner: MediaAudioPlaybackOwner) {
    interruptionBeganHandlers[owner] = nil
    interruptionEndedHandlers[owner] = nil
    routeUnavailableHandlers[owner] = nil
    voiceHandlers[owner] = nil
  }

  /// Stop the desktop before the microphone opens, even when no category notification arrives.
  public func voiceInputChanged(_ active: Bool) {
    for handler in voiceHandlers.values { handler(active) }
  }

  /// Marks `owner` as actively playing, activates `.playback` for its preferred mode, and preempts
  /// any other active foreground playback owner so voice clips and videos do not overlap.
  /// Returns false if voice input is using the microphone.
  public func beginPlayback(for owner: MediaAudioPlaybackOwner, onPreempt: (() -> Void)? = nil) -> Bool {
    guard !microphoneInUse() else {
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

  public func yieldToVoiceInput() {
    for owner in state.yieldToVoiceInput() {
      preemptHandlers.removeValue(forKey: owner)?()
    }
  }

  /// Marks `owner` as paused, finished, failed, or stopped, deactivating `AVAudioSession` with
  /// `.notifyOthersOnDeactivation` once no active playback owner remains.
  public func endPlayback(for owner: MediaAudioPlaybackOwner) {
    preemptHandlers.removeValue(forKey: owner)
    let action = state.endPlayback(for: owner)
    apply(action)
  }

  /// Configures `.ambient` (`[.mixWithOthers]`) for foreground notification cues only when no
  /// voice clip or video is actively holding a `.playback` session.
  public func prepareAmbientCue() {
    apply(state.actionForAmbientCue())
  }

  public func interruptionBegan() {
    preemptHandlers.removeAll()
    apply(state.handleInterruptionBegan())
    for handler in interruptionBeganHandlers.values { handler() }
  }

  public func interruptionEnded(shouldResume: Bool) {
    for handler in interruptionEndedHandlers.values { handler(shouldResume) }
  }

  public func routeUnavailable() {
    for handler in routeUnavailableHandlers.values { handler() }
  }
}
