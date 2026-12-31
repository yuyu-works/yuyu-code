/// Foreground playback ownership and lifecycle dispatch. The app supplies the system operations.
@MainActor public final class MediaAudioPlaybackCoordinator {
  public enum Output { case headphones, speaker, other }
  public enum Activation: Sendable { case success, busy, failed }

  private let microphoneInUse: () -> Bool
  private let callInProgress: () -> Bool
  private let otherAudioActive: () -> Bool
  private var applicationActive = true
  private let output: () -> Output
  private let configure: (MediaAudioSessionAction, MediaAudioSessionMode?) -> Activation
  private var state = MediaAudioSessionState()
  private var preemptHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var interruptionBeganHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var interruptionEndedHandlers: [MediaAudioPlaybackOwner: (Bool) -> Void] = [:]
  private var routeUnavailableHandlers: [MediaAudioPlaybackOwner: () -> Void] = [:]
  private var desktops: [MediaAudioPlaybackOwner: () -> RemoteDesktopAudioListener?] = [:]

  public init(
    microphoneInUse: @escaping () -> Bool, callInProgress: @escaping () -> Bool,
    otherAudioActive: @escaping () -> Bool,
    output: @escaping () -> Output,
    apply: @escaping (MediaAudioSessionAction, MediaAudioSessionMode?) -> Activation
  ) {
    self.microphoneInUse = microphoneInUse
    self.callInProgress = callInProgress
    self.otherAudioActive = otherAudioActive
    self.output = output
    self.configure = apply
  }

  @discardableResult private func apply(_ action: MediaAudioSessionAction) -> Activation {
    configure(action, state.activeMode)
  }

  public var hasActivePlayback: Bool { state.hasActivePlayback }
  public var hasDesktop: Bool { !desktops.isEmpty }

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
    desktops[owner] = { [weak sound] in sound }
    sound.setSuspended(!applicationActive || microphoneInUse())
    sound.callInProgress = callInProgress
    sound.otherAudioActive = otherAudioActive
    sound.beginPlayback = { [weak self, weak sound] in
      guard let self else { return .failed }
      if !applicationActive || microphoneInUse() {
        sound?.setSuspended(true)
        return .busy
      }
      let result = activate(owner) { [weak sound] in sound?.preempted() }
      guard result == .success else { return result }
      if avoidSpeakerOnResume && output() == .speaker {
        avoidSpeakerOnResume = false
        sound?.headphonesRemoved()
        endPlayback(for: owner)
        return .busy
      }
      return .success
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
    desktops[owner] = nil
  }

  /// Stop the desktop before the microphone opens, even when no category notification arrives.
  public func voiceInputChanged(_ active: Bool) {
    for desktop in desktops.values { desktop()?.setSuspended(active || !applicationActive) }
  }

  /// The recorder may release its session before the desktop sees its scene deactivate.
  public func applicationActiveChanged(_ active: Bool) {
    applicationActive = active
    voiceInputChanged(microphoneInUse())
    if active { playbackAvailable() }
  }

  public func callsChanged() {
    guard hasDesktop else { return }
    guard callInProgress() else { return playbackAvailable() }
    for desktop in desktops.values { desktop()?.interruptionBegan() }
  }

  public func playbackAvailable() {
    for desktop in desktops.values { desktop()?.playbackAvailable() }
  }

  /// Marks `owner` as actively playing, activates `.playback` for its preferred mode, and preempts
  /// any other active foreground playback owner so voice clips and videos do not overlap.
  /// Returns false if voice input is using the microphone.
  public func beginPlayback(for owner: MediaAudioPlaybackOwner, onPreempt: (() -> Void)? = nil) -> Bool {
    guard !microphoneInUse() else {
      yieldToVoiceInput()
      return false
    }
    return activate(owner, onPreempt: onPreempt) == .success
  }

  private func activate(_ owner: MediaAudioPlaybackOwner, onPreempt: (() -> Void)?) -> Activation {
    let othersToPreempt = state.activeOwners.filter { $0 != owner }.compactMap { preemptHandlers[$0] }
    if let onPreempt {
      preemptHandlers[owner] = onPreempt
    }
    let action = state.beginPlayback(for: owner)
    let result = apply(action)
    guard result == .success else {
      endPlayback(for: owner)
      return result
    }
    for preempt in othersToPreempt {
      preempt()
    }
    return .success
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
