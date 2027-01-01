import AVFAudio
import Foundation
import Speech
import SwiftUI
import UIKit
import YuyuKit

/// Actionable voice input error surfaced in the composer or Remote Desktop bar.
enum VoiceInputIssue: Equatable {
  case microphonePermissionDenied
  case speechPermissionDenied
  case systemUnavailable
  case volcengineNotConfigured
  case volcengine(VolcengineAsrError)
  case sampleModeBlocked
  case cloudVoiceBlocked
  case audioSessionFailed(String)

  /// Whether the UI should offer a one-tap "Use system recognition this time" fallback.
  var canFallbackToSystem: Bool {
    switch self {
    case .volcengine, .volcengineNotConfigured: true
    default: false
    }
  }

  /// Whether the UI should offer an "Open Settings" button to grant iOS permissions.
  var opensSystemSettings: Bool {
    switch self {
    case .microphonePermissionDenied, .speechPermissionDenied: true
    default: false
    }
  }

  /// Whether the UI should offer a shortcut to Yuyu Code's Voice input settings page.
  var opensVoiceSettings: Bool {
    switch self {
    case .volcengineNotConfigured, .volcengine, .systemUnavailable: true
    default: false
    }
  }
}

/// Lifecycle phase of an in-flight voice dictation session.
enum VoiceInputPhase: Equatable {
  case idle
  case preparing
  case recording
  case finalizing
  case error(VoiceInputIssue)

  var isActive: Bool {
    switch self {
    case .preparing, .recording, .finalizing: true
    case .idle, .error: false
    }
  }
}

/// Active backend badge shown inside the live recording bar.
enum VoiceActiveBackend: Equatable {
  case onDeviceSystem
  case appleServerSystem
  case volcengine
}

/// Each attempt owns its microphone, backend and callbacks until completion or cancellation.
@MainActor
@Observable
final class VoiceInputController {
  private(set) var phase: VoiceInputPhase = .idle
  private(set) var backend: VoiceActiveBackend = .onDeviceSystem
  @ObservationIgnored private var pausedTranscript = PausedVoiceTranscript()
  private(set) var transcript = "" {
    didSet {
      pausedTranscript.observe(transcript)
      recording?.recognized(transcript)
    }
  }
  private(set) var elapsedSeconds = 0
  private(set) var levels: [CGFloat] = Array(repeating: 0.12, count: VoiceInputController.barCount)
  private(set) var statusNote: LocalizedStringResource?
  struct AppleConsent: Equatable {
    let locale: Locale
    let generation: Int
    let owner: PairingAccount
    let draft: DraftStore.VoiceDraft?
    let recording: VoiceDraftRecording?

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.generation == rhs.generation }
  }
  private(set) var pendingAppleServerConsent: AppleConsent?

  static let barCount = 22
  static let maxDurationSeconds = VoiceInputPreferences.maxRecordingDurationSeconds

  @ObservationIgnored var onAutoFinish: (@MainActor (String) -> Void)?
  @ObservationIgnored var isCoveredByModal: (() -> Bool)?
  @ObservationIgnored private weak var app: AppModel?
  @ObservationIgnored private weak var account: AccountModel?
  @ObservationIgnored private var owner: PairingAccount?
  @ObservationIgnored private var draft: DraftStore.VoiceDraft?
  @ObservationIgnored private(set) var recording: VoiceDraftRecording?
  private let accountObserver = UUID()
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var pendingLanguage: AppLanguage = .system
  @ObservationIgnored private var preparation: Task<Void, Never>?
  @ObservationIgnored private var timer: Task<Void, Never>?
  @ObservationIgnored private var audioEngine: AVAudioEngine?
  private static var audioHolders = VoiceAudioHolders()
  /// True while a recording holds the app's audio session, which alert sounds must leave alone.
  static var holdsAudioSession: Bool { audioHolders.isHeld }
  @ObservationIgnored private var finishRecognition: (@MainActor () async throws -> String)?
  @ObservationIgnored private var cancelRecognition: (@MainActor () -> Void)?
  @ObservationIgnored private var observers: [NSObjectProtocol] = []

  // A supplied New session prompt may have no safe draft slot. A desktop preview doesn't use one.
  private let requiresDraft: Bool

  init(requiresDraft: Bool = false) {
    self.requiresDraft = requiresDraft
  }

  isolated deinit {
    leavePage()
  }

  private var canContinue: Bool {
    guard let owner, account === app?.account, owner === account?.pairingAccount else { return false }
    return backend == .onDeviceSystem ? owner.isCurrent : owner.allowsCloudVoice
  }

  func bind(to app: AppModel) {
    if phase.isActive && !canContinue { interrupt() }
    if let pendingAppleServerConsent, pendingAppleServerConsent.owner !== app.account.pairingAccount {
      dismissAppleServerConsent()
    }
    self.app = app
    account = app.account
  }

  private func observe(_ owner: PairingAccount, cloudVoice: Bool, id: Int) -> Bool {
    owner.observeEnd(accountObserver, cloudVoice: cloudVoice) { [weak self] in
      Task { @MainActor [weak self] in
        guard let self, self.generation == id else { return }
        self.interrupt()
      }
    }
  }

  func start(
    appLanguage: AppLanguage,
    engineOverride: VoiceInputEngine? = nil,
    isSample: Bool = false,
    draft: DraftStore.VoiceDraft? = nil,
    recording: VoiceDraftRecording? = nil
  ) {
    guard !phase.isActive, recording?.isCurrent != false else { return }
    let engine = engineOverride ?? VoiceInputPreferences.engine()
    guard !isSample || engine != .volcengine else {
      phase = .error(.sampleModeBlocked)
      return
    }
    generation += 1
    let id = generation
    guard let app, account === app.account, let owner = account?.pairingAccount, owner.isCurrent,
      draft?.belongs(to: owner) != false
    else { return cancel() }
    if engine == .volcengine && !owner.allowsCloudVoice { return fail(.cloudVoiceBlocked) }
    guard observe(owner, cloudVoice: engine == .volcengine, id: id) else { return cancel() }
    self.owner = owner
    self.draft = draft
    if app.teamInstancesEnabled { app.voiceInputs.add(self) }
    self.recording = recording
    pendingLanguage = appLanguage
    pendingAppleServerConsent = nil
    statusNote = nil
    transcript = ""
    elapsedSeconds = 0
    levels = Array(repeating: 0.12, count: Self.barCount)
    backend = engine == .volcengine ? .volcengine : .onDeviceSystem
    phase = .preparing
    observeInterruptions(id: id)
    preparation = Task { [weak self] in
      guard let self, self.generation == id else { return }
      await self.prepareAndStart(engine: engine, appLanguage: appLanguage, id: id)
    }
  }

  func confirmAppleServerConsentAndStart(for request: AppleConsent) {
    guard request.generation == generation, request.owner === account?.pairingAccount, request.owner.isCurrent,
      request.recording?.isCurrent != false
    else { return }
    guard request.owner.allowsCloudVoice else { return fail(.cloudVoiceBlocked) }
    VoiceInputPreferences.grantAppleServerConsent(for: request.locale.identifier)
    start(appLanguage: pendingLanguage, engineOverride: .system, draft: request.draft, recording: request.recording)
  }

  func dismissAppleServerConsent() {
    pendingAppleServerConsent = nil
  }

  func dismissError() {
    if case .error = phase { phase = .idle }
  }

  /// A tap queued by a disappearing bar cannot finish the next recording.
  func finishDraft(_ attempt: VoiceDraftRecording, using action: @escaping @MainActor (String) -> Void) {
    Task { @MainActor [weak self] in
      guard let self, self.recording === attempt else { return }
      _ = await finish(using: action)
    }
  }

  /// Only the first caller can consume the final text. A cancelled attempt never returns a draft.
  func finish(keepingPartial: Bool = false, using action: (@MainActor (String) -> Void)? = nil) async -> String {
    guard phase == .recording, let finishRecognition else { return "" }
    guard canContinue else {
      interrupt()
      return ""
    }
    let id = generation
    if keepingPartial { pausedTranscript.begin(transcript) }
    phase = .finalizing
    stopCapture()
    timer = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(12)) } catch { return }
      guard let self, self.generation == id, self.phase == .finalizing else { return }
      self.failRecognition(URLError(.timedOut))
    }
    do {
      let result = try await finishRecognition()
      guard generation == id else { return "" }
      guard canContinue else {
        interrupt()
        return ""
      }
      if isCoveredByModal?() == true {
        leavePage()
        return ""
      }
      generation += 1
      stopObservingAccount()
      timer?.cancel()
      timer = nil
      self.finishRecognition = nil
      cancelRecognition = nil
      let final = result.trimmingCharacters(in: .whitespacesAndNewlines)
      let preview = pausedTranscript.take()
      transcript = final.isEmpty ? (preview ?? "") : final
      phase = .idle
      if let recording {
        self.recording = nil
        // The account-bound pause handler owns this result, including any fallback to the live editor.
        if keepingPartial && !transcript.isEmpty { return transcript }
        recording.finish(transcript, using: action)
        return ""
      }
      return transcript
    } catch {
      if generation == id { failRecognition(error) }
      return ""
    }
  }

  // Keep watching through finalization, even after the microphone stops.
  private func stopObservingAccount() {
    owner?.removeObserver(accountObserver)
    app?.voiceInputs.remove(self)
    owner = nil
    draft = nil
  }

  func interrupt(switching: Bool = false, discarding: Bool = false) {
    let words = pausedTranscript.take() ?? transcript.trimmingCharacters(in: .whitespacesAndNewlines)
    let destination = draft
    let interrupted = phase.isActive && !words.isEmpty
    let speaker = interrupted && !switching && canContinue ? owner : nil
    // Stop the recognizer without cancelling the original editor's one use of these words.
    let attempt = speaker == nil ? nil : recording
    if attempt != nil { recording = nil }
    cancel()
    guard interrupted, let app,
      attempt != nil || destination != nil || app.teamInstancesEnabled || (requiresDraft && !app.isSample)
    else { return }
    keepInterrupted(
      words, in: discarding ? nil : destination, switching: switching, attempt: attempt, speaker: speaker)
  }

  private func keepInterrupted(
    _ words: String, in destination: DraftStore.VoiceDraft?, switching: Bool, attempt: VoiceDraftRecording?,
    speaker: PairingAccount?
  ) {
    guard let app else { return }
    func sameSpeaker(_ app: AppModel) -> Bool {
      !switching && speaker === app.account.pairingAccount && app.account.pairingAccount.isCurrent
    }
    let editing = sameSpeaker(app) && onAutoFinish != nil && attempt?.isCurrent == true
    let receipt = destination?.keep(words, editing: editing)
    let displayed =
      receipt != nil && editing && sameSpeaker(app) && destination?.belongs(to: app.account.pairingAccount) == true
    if displayed {
      // The editor already has the words even if the file write later fails. Never insert them twice.
      attempt?.cancel()
      onAutoFinish?(words)
    }

    let insert = editing ? onAutoFinish : nil
    func resolve(_ app: AppModel, saved: Bool) {
      if displayed && sameSpeaker(app) { return }
      let route = VoiceInterruptionRoute.choose(
        hasDraft: destination != nil, saved: saved, sameSpeaker: sameSpeaker(app) && attempt != nil,
        editorIsCurrent: insert != nil && attempt?.isCurrent == true)
      route.deliver(words, to: attempt, onAutoFinish: insert)
      if route == .notKept {
        Self.reportInterruptedText(in: app)
      } else if route == .originalDraft {
        if !switching && !editing { app.interruptedVoiceRevision += 1 }
      }
    }

    guard let receipt else { return resolve(app, saved: false) }
    Task { [weak app] in
      let saved = await receipt.value
      // A different account may have opened the same editor while the disk was busy.
      if let app { resolve(app, saved: saved) }
    }
  }

  static func reportInterruptedText(in app: AppModel) {
    app.toast = Toast(
      message: String(localized: "Voice input was interrupted, and the recognized text wasn’t kept."),
      action: String(localized: "Close")
    ) {}
  }

  /// Return the partial text before the editor changes, even during finalization.
  func leavePage() {
    guard phase != .idle || pendingAppleServerConsent != nil else { return }
    // The account observer may still be queued when the outgoing editor disappears.
    if phase.isActive && !canContinue { return interrupt() }
    let attempt = recording
    let words = transcript
    let canKeep = phase.isActive && owner?.isCurrent == true
    if canKeep { recording = nil }
    cancel()
    if canKeep { attempt?.interrupt(words) }
  }

  func cancel(_ attempt: VoiceDraftRecording) {
    if recording === attempt { cancel() }
  }

  func cancel() {
    generation += 1
    pausedTranscript.cancel()
    recording?.cancel()
    recording = nil
    stopObservingAccount()
    stopCapture()
    cancelRecognition?()
    cancelRecognition = nil
    finishRecognition = nil
    transcript = ""
    elapsedSeconds = 0
    statusNote = nil
    pendingAppleServerConsent = nil
    phase = .idle
  }

  private func stopCapture() {
    timer?.cancel()
    timer = nil
    preparation?.cancel()
    preparation = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    if let audioEngine {
      audioEngine.inputNode.removeTap(onBus: 0)
      audioEngine.stop()
      self.audioEngine = nil
    }
    deactivateAudioSession()
  }

  private func failRecognition(_ error: Error) {
    guard canContinue else { return interrupt() }
    if backend == .volcengine {
      let failure = error as? VolcengineAsrError ?? VolcengineAsrError(kind: .network, message: "Voice stream failed")
      fail(.volcengine(failure))
    } else {
      fail(.systemUnavailable)
    }
  }

  private func fail(_ issue: VoiceInputIssue) {
    // System, analyzer and streaming failures may all beat the pending finish callback.
    let partial = pausedTranscript.take()
    if let partial { transcript = partial }
    if partial != nil
      || (phase == .finalizing && recording != nil
        && !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    {
      // Interruption clears the owner, so check the speaker before returning the words.
      let showError = canContinue
      interrupt()
      if showError { phase = .error(issue) }
      return
    }
    // Keep words from an active editor, but clear preparation and consent state on early failures.
    if phase.isActive { leavePage() } else { cancel() }
    phase = .error(issue)
  }

  private func autoFinish(id: Int, pausing: Bool = false) async {
    guard id == generation else { return }
    if phase == .preparing {
      cancel()
      return
    }
    guard phase == .recording else { return }
    // The app can go to the background before it learns that the speaker has changed.
    let speaker = owner
    let destination = pausing ? draft : nil
    let attempt = recording
    // Preserve the speaker even when a separate prompt or a pending first send has no draft slot.
    let keep = destination != nil || (pausing && requiresDraft && app?.isSample == false)
    let text = await finish(keepingPartial: keep, using: onAutoFinish)
    guard !text.isEmpty else { return }
    if keep {
      keepInterrupted(text, in: destination, switching: false, attempt: attempt, speaker: speaker)
    } else {
      onAutoFinish?(text)
    }
  }

  #if DEBUG
    /// Populates a deterministic preview state for simulator screenshots without live mic hardware.
    func showPreviewRecording(
      transcript: String,
      elapsedSeconds: Int = 14,
      backend: VoiceActiveBackend = .volcengine
    ) {
      self.backend = backend
      self.transcript = transcript
      self.elapsedSeconds = elapsedSeconds
      self.levels = [
        0.20, 0.36, 0.54, 0.78, 0.42, 0.90, 0.65, 0.30, 0.58, 0.85, 0.96,
        0.72, 0.44, 0.82, 0.60, 0.35, 0.74, 0.88, 0.50, 0.38, 0.26, 0.18,
      ]
      finishRecognition = { transcript }
      self.phase = .recording
    }
  #endif

  // MARK: - Startup & permissions

  private func prepareAndStart(engine: VoiceInputEngine, appLanguage: AppLanguage, id: Int) async {
    let micAllowed = await requestMicrophonePermission()
    guard generation == id else { return }
    guard micAllowed else { return fail(.microphonePermissionDenied) }

    if engine == .system {
      let speechAllowed = await requestSpeechPermission()
      guard generation == id else { return }
      guard speechAllowed else { return fail(.speechPermissionDenied) }
    }

    // A permission alert can leave the app inactive briefly after its completion handler fires.
    while UIApplication.shared.applicationState == .inactive {
      do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
      guard generation == id else { return }
    }
    guard canContinue, UIApplication.shared.applicationState == .active,
      isCoveredByModal?() != true
    else { return cancel() }
    observeResignActive(id: id)
    switch engine {
    case .volcengine:
      await startVolcengine(id: id)
    case .system:
      let locale = VoiceLanguageResolver.recognitionLocale(appLanguage: appLanguage)
      if #available(iOS 26.0, *), await tryStartSpeechAnalyzer(locale: locale, id: id) { return }
      guard generation == id else { return }
      startLegacySpeechRecognizer(locale: locale, id: id)
    }
  }

  private func requestMicrophonePermission() async -> Bool {
    switch AVAudioApplication.shared.recordPermission {
    case .granted:
      return true
    case .denied:
      return false
    case .undetermined:
      return await withCheckedContinuation { continuation in
        AVAudioApplication.requestRecordPermission { @Sendable granted in
          continuation.resume(returning: granted)
        }
      }
    @unknown default:
      return false
    }
  }

  private func requestSpeechPermission() async -> Bool {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized:
      return true
    case .denied, .restricted:
      return false
    case .notDetermined:
      return await withCheckedContinuation { continuation in
        SFSpeechRecognizer.requestAuthorization { @Sendable status in
          continuation.resume(returning: status == .authorized)
        }
      }
    @unknown default:
      return false
    }
  }

  // MARK: - System recognition

  @available(iOS 26.0, *)
  private func tryStartSpeechAnalyzer(locale: Locale, id: Int) async -> Bool {
    guard SpeechTranscriber.isAvailable,
      let resolved = await SpeechTranscriber.supportedLocale(equivalentTo: locale),
      generation == id
    else { return false }
    let transcriber = SpeechTranscriber(locale: resolved, preset: .progressiveTranscription)
    let status = await AssetInventory.status(forModules: [transcriber])
    guard generation == id else { return false }
    switch status {
    case .installed:
      break
    case .supported, .downloading:
      // Under an internal-only policy use an installed recognizer or try the local fallback.
      guard owner?.allowsCloudVoice == true else { return false }
      statusNote = LocalizedStringResource("Downloading on-device speech model…", table: "Yuyu")
      do {
        _ = try await AssetInventory.reserve(locale: resolved)
        guard generation == id, owner?.allowsCloudVoice == true else { return false }
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
          guard generation == id, owner?.allowsCloudVoice == true else { return false }
          try await request.downloadAndInstall()
        }
      } catch {
        if generation == id { statusNote = nil }
        return false
      }
      guard generation == id else { return false }
      statusNote = nil
    default:
      return false
    }

    guard let engine = prepareEngine() else { return true }
    let format = engine.inputNode.outputFormat(forBus: 0)
    let targetFormat = await SpeechAnalyzer.bestAvailableAudioFormat(
      compatibleWith: [transcriber], considering: format
    )
    guard generation == id else { return false }
    guard let targetFormat else {
      deactivateAudioSession()
      return false
    }

    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let (input, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    do {
      try await analyzer.prepareToAnalyze(in: targetFormat)
      guard generation == id else { return false }
      try await analyzer.start(inputSequence: input)
    } catch {
      if generation == id { deactivateAudioSession() }
      return false
    }
    guard generation == id else {
      continuation.finish()
      await analyzer.cancelAndFinishNow()
      return false
    }

    let results = Task { @MainActor [weak self] in
      var committed = ""
      do {
        for try await result in transcriber.results {
          guard let self, self.generation == id else { break }
          guard self.canContinue else {
            self.interrupt()
            break
          }
          let segment = String(result.text.characters)
          self.transcript = committed + segment
          if result.isFinal { committed += segment }
        }
      } catch {
        if let self, self.generation == id { self.failRecognition(error) }
      }
      return committed
    }
    finishRecognition = {
      continuation.finish()
      try await analyzer.finalizeAndFinishThroughEndOfInput()
      return await results.value
    }
    cancelRecognition = {
      continuation.finish()
      results.cancel()
      Task { await analyzer.cancelAndFinishNow() }
    }
    startCapture(engine, id: id, target: targetFormat) { buffer in
      continuation.yield(AnalyzerInput(buffer: buffer))
    }
    return true
  }

  private func startLegacySpeechRecognizer(locale: Locale, id: Int) {
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
      return fail(.systemUnavailable)
    }
    let local = recognizer.supportsOnDeviceRecognition
    // Even a previously granted consent cannot authorize a cloud fallback for another server.
    if !local {
      guard let owner, owner.isCurrent else { return cancel() }
      guard observe(owner, cloudVoice: true, id: id) else { return fail(.cloudVoiceBlocked) }
    }
    if !local && !VoiceInputPreferences.hasAppleServerConsent(for: locale.identifier) {
      guard let owner else { return cancel() }
      let destination = draft
      let attempt = recording
      recording = nil
      cancel()
      pendingAppleServerConsent = AppleConsent(
        locale: locale, generation: generation, owner: owner, draft: destination, recording: attempt)
      return
    }

    guard let engine = prepareEngine() else { return }
    backend = local ? .onDeviceSystem : .appleServerSystem
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.requiresOnDeviceRecognition = local

    // Buffer one final value in case the recognizer ends before the user taps Done.
    let (finalResult, continuation) = AsyncStream<String>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let task = recognizer.recognitionTask(with: request) { @Sendable [weak self] result, error in
      let text = result?.bestTranscription.formattedString
      let final = result?.isFinal == true
      let failed = error != nil
      Task { @MainActor [weak self] in
        guard let self, self.generation == id, self.canContinue else { return }
        if let text { self.transcript = text }
        if final {
          continuation.yield(text ?? "")
          continuation.finish()
          await self.autoFinish(id: id)
        } else if failed {
          self.fail(.systemUnavailable)
        }
      }
    }
    finishRecognition = {
      request.endAudio()
      for await value in finalResult { return value }
      return ""
    }
    cancelRecognition = {
      task.cancel()
      continuation.finish()
    }
    startCapture(engine, id: id, speechRequest: request)
  }

  // MARK: - Volcengine

  private func startVolcengine(id: Int) async {
    guard owner?.allowsCloudVoice == true else { return fail(.cloudVoiceBlocked) }
    guard let credentials = try? VoiceInputSecretStore().load(), credentials.isConfigured else {
      return fail(.volcengineNotConfigured)
    }
    let client = VolcengineAsrClient(credentials: credentials, polish: VoiceInputPreferences.polishOptions())
    cancelRecognition = { Task { await client.cancel() } }
    do {
      try await client.start(account: owner) { [weak self] event in
        Task { @MainActor [weak self] in
          guard let self, self.generation == id, self.canContinue else { return }
          switch event {
          case .connected: break
          case .transcript(let text, _): self.transcript = text
          case .failed(let error): self.fail(.volcengine(error))
          }
        }
      }
    } catch {
      if generation == id { failRecognition(error) }
      return
    }

    guard generation == id, canContinue, let engine = prepareEngine() else { return }
    guard
      let format = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: Double(VolcengineAsrProtocol.sampleRate),
        channels: AVAudioChannelCount(VolcengineAsrProtocol.channels), interleaved: true
      )
    else {
      return fail(.audioSessionFailed("No PCM format"))
    }

    // A single sender preserves tap order. Drain queued buffers before sending the final packet.
    let (audio, continuation) = AsyncStream<Data>.makeStream()
    let sender = Task { @MainActor [weak self] in
      do {
        for await pcm in audio {
          guard !Task.isCancelled, let self, self.generation == id else { return }
          guard self.isCoveredByModal?() != true else { return self.leavePage() }
          try await client.appendPcm(pcm)
        }
      } catch {
        if let self, self.generation == id { self.failRecognition(error) }
      }
    }
    finishRecognition = { [weak self] in
      continuation.finish()
      await sender.value
      guard self?.generation == id else { return "" }
      return try await client.finish()
    }
    cancelRecognition = {
      sender.cancel()
      continuation.finish()
      Task { await client.cancel() }
    }
    startCapture(engine, id: id, target: format) { buffer in
      if let pcm = Self.extractInt16PCM(from: buffer) { continuation.yield(pcm) }
    }
  }

  // MARK: - Capture and interruptions

  private func prepareEngine() -> AVAudioEngine? {
    guard UIApplication.shared.applicationState == .active else {
      cancel()
      return nil
    }
    MediaAudioSessionCoordinator.shared.voiceInputChanged(true)
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(
        .playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker, .allowBluetoothHFP])
      try session.setActive(true)
      Self.audioHolders.take(self)
    } catch {
      MediaAudioSessionCoordinator.shared.voiceInputChanged(Self.holdsAudioSession)
      fail(.audioSessionFailed("Audio session unavailable"))
      return nil
    }

    let engine = AVAudioEngine()
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      fail(.audioSessionFailed("Missing microphone input format"))
      return nil
    }
    return engine
  }

  private func deactivateAudioSession() {
    // Ending the session would also stop a recording in another window.
    guard Self.audioHolders.giveBack(self) else { return }
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    MediaAudioSessionCoordinator.shared.voiceInputChanged(false)
  }

  private func startCapture(
    _ engine: AVAudioEngine, id: Int, target: AVAudioFormat? = nil,
    speechRequest: SFSpeechAudioBufferRecognitionRequest? = nil,
    consume: @escaping @Sendable (AVAudioPCMBuffer) -> Void = { _ in }
  ) {
    guard canContinue, UIApplication.shared.applicationState == .active,
      isCoveredByModal?() != true
    else { return cancel() }
    let node = engine.inputNode
    let format = node.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0,
      let tap = Self.makeTap(
        format: format, target: target, request: speechRequest,
        cloudOwner: backend == .appleServerSystem ? owner : nil, consume: consume,
        level: { [weak self] rms in
          Task { @MainActor [weak self] in
            guard let self, self.generation == id else { return }
            self.pushLevel(rms)
          }
        }
      )
    else { return fail(.audioSessionFailed("Unsupported microphone format")) }

    node.installTap(onBus: 0, bufferSize: 1600, format: format, block: tap)
    audioEngine = engine
    do {
      engine.prepare()
      try engine.start()
    } catch {
      return fail(.audioSessionFailed("Could not start microphone"))
    }
    preparation = nil
    phase = .recording
    let startTime = ContinuousClock.now
    timer = Task { [weak self] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
        guard let self, self.generation == id, self.phase == .recording else { return }
        // Thread cards can present their own sheets without changing the screen's presentation state.
        guard self.isCoveredByModal?() != true else { return self.leavePage() }
        let elapsed = Int(startTime.duration(to: .now).components.seconds)
        if self.elapsedSeconds != elapsed { self.elapsedSeconds = elapsed }
        if elapsed >= Self.maxDurationSeconds {
          self.timer = nil
          await self.autoFinish(id: id)
          return
        }
      }
    }
  }

  // AVAudioNodeTapBlock can run on an audio thread. Create it outside MainActor so the
  // runtime does not inherit its isolation. Each tap owns a single converter.
  private nonisolated static func makeTap(
    format: AVAudioFormat, target: AVAudioFormat?, request: SFSpeechAudioBufferRecognitionRequest?,
    cloudOwner: PairingAccount?,
    consume: @escaping @Sendable (AVAudioPCMBuffer) -> Void, level: @escaping @Sendable (CGFloat) -> Void
  ) -> AVAudioNodeTapBlock? {
    let converter: AVAudioConverter?
    if let target, target != format {
      guard let created = AVAudioConverter(from: format, to: target) else { return nil }
      converter = created
    } else {
      converter = nil
    }
    return { buffer, _ in
      level(normalizedLevel(from: buffer))
      if let request {
        guard cloudOwner?.allowsCloudVoice != false else { return }
        request.append(buffer)
      } else if let converter, let target {
        if let pcm = convert(buffer: buffer, using: converter, to: target) { consume(pcm) }
      } else {
        consume(buffer)
      }
    }
  }

  private func observeInterruptions(id: Int) {
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
        [weak self] _ in
        Task { @MainActor [weak self] in await self?.autoFinish(id: id, pausing: true) }
      })
    observers.append(
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main
      ) { [weak self] notification in
        guard
          (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
            == AVAudioSession.InterruptionType.began.rawValue
        else { return }
        Task { @MainActor [weak self] in await self?.autoFinish(id: id, pausing: true) }
      })
    observers.append(
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: AVAudioSession.sharedInstance(), queue: .main
      ) { [weak self] notification in
        guard
          (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt)
            == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
        else { return }
        Task { @MainActor [weak self] in await self?.autoFinish(id: id, pausing: true) }
      })
  }

  private func observeResignActive(id: Int) {
    observers.append(
      NotificationCenter.default.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        Task { @MainActor [weak self] in await self?.autoFinish(id: id, pausing: true) }
      })
  }

  private func pushLevel(_ level: CGFloat) {
    guard phase == .recording else { return }
    var next = levels
    if next.count >= Self.barCount {
      next.removeFirst()
    }
    next.append(max(0.10, min(1.0, level)))
    levels = next
  }

  private nonisolated static func normalizedLevel(from buffer: AVAudioPCMBuffer) -> CGFloat {
    let frameLength = Int(buffer.frameLength)
    guard frameLength > 0 else { return 0.1 }
    if let floatData = buffer.floatChannelData?[0] {
      var sum: Float = 0
      for i in 0..<frameLength {
        let s = floatData[i]
        sum += s * s
      }
      let rms = sqrt(sum / Float(frameLength))
      let db = 20 * log10(max(rms, 0.0001))
      let normalized = max(0, min(1, (db + 50) / 45))
      return CGFloat(0.12 + normalized * 0.88)
    }
    if let int16Data = buffer.int16ChannelData?[0] {
      var sum: Double = 0
      for i in 0..<frameLength {
        let s = Double(int16Data[i]) / 32768.0
        sum += s * s
      }
      let rms = sqrt(sum / Double(frameLength))
      let db = 20 * log10(max(rms, 0.0001))
      let normalized = max(0, min(1, (db + 50) / 45))
      return CGFloat(0.12 + normalized * 0.88)
    }
    return 0.12
  }

  private nonisolated static func convert(
    buffer: AVAudioPCMBuffer,
    using converter: AVAudioConverter,
    to format: AVAudioFormat
  ) -> AVAudioPCMBuffer? {
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(max(1, ceil(Double(buffer.frameLength) * ratio) + 64))
    guard let outBuffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
    var consumed = false
    var convError: NSError?
    let status = converter.convert(to: outBuffer, error: &convError) { _, outStatus in
      if consumed {
        outStatus.pointee = .noDataNow
        return nil
      }
      consumed = true
      outStatus.pointee = .haveData
      return buffer
    }
    guard convError == nil, status != .error, outBuffer.frameLength > 0 else { return nil }
    return outBuffer
  }

  private nonisolated static func extractInt16PCM(from buffer: AVAudioPCMBuffer) -> Data? {
    let frames = Int(buffer.frameLength)
    guard frames > 0, let channel = buffer.int16ChannelData?[0] else { return nil }
    return Data(bytes: channel, count: frames * MemoryLayout<Int16>.size)
  }
}
