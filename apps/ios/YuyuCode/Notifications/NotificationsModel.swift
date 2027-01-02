import ActivityKit
import Observation
import Synchronization
import UIKit
import UserNotifications
import WidgetKit
import YuyuKit
import os

/// This device's notifications from its hosts: the APNs token and the Live Activity's, sent with
/// each host's choices to every host whose welcome offers `Push.feature`, the keys that check what
/// the hosts send, kept where the extensions read them, and the notifications on screen that no
/// longer apply, cleared.
@Observable
final class NotificationsModel {
  static let shared = NotificationsModel()

  static let liveActivityKey = "notificationsLiveActivity"
  static let liveActivityProgressKey = "notificationsLiveActivityProgress"
  static let detailsKey = "notificationsDetails"
  static let soundPreferencesKey = "notificationsSoundPreferences"

  /// iOS's permission for Kettu's notifications.
  private(set) var authorization: UNAuthorizationStatus = .notDetermined
  /// Each host's notifications as it last said them, by host id.
  private(set) var states: [String: NotificationsState] = [:]
  private(set) var savingExpiry: Set<String> = []
  @ObservationIgnored private var expiryRevision: [String: Int] = [:]
  /// The hosts that cannot tell whether the user is at them, as the daemon, which has no screen.
  private(set) var screenless: Set<String> = []
  /// Device-local notification sound preferences shared with `YuyuNotifications` and hosts.
  private(set) var soundPreferences: NotificationSoundPreferences = NotificationsModel.loadSoundPreferences()

  /// The Live Activity while requests wait or sessions run, on every host; this device's, not a host's.
  var liveActivity: Bool {
    get {
      access(keyPath: \.liveActivity)
      return UserDefaults.standard.object(forKey: Self.liveActivityKey) as? Bool ?? true
    }
    set {
      withMutation(keyPath: \.liveActivity) { UserDefaults.standard.set(newValue, forKey: Self.liveActivityKey) }
      if !newValue { activities.endAll() } else { syncLiveActivitiesNow(force: true) }
      syncAll()
    }
  }

  /// Whether running work, finished turns and reached limits show by themselves, as they do unless
  /// the user turns it off: without it only requests and errors do, from the app and from the hosts,
  /// which get it as `liveActivityProgress`. Agents that ask for nothing would then never show.
  var liveActivityProgress: Bool {
    get {
      access(keyPath: \.liveActivityProgress)
      return UserDefaults.standard.object(forKey: Self.liveActivityProgressKey) as? Bool ?? true
    }
    set {
      withMutation(keyPath: \.liveActivityProgress) {
        UserDefaults.standard.set(newValue, forKey: Self.liveActivityProgressKey)
      }
      syncLiveActivitiesNow(force: true)
      syncAll()
    }
  }

  /// How smoothly what works moves in the closed Dynamic Island. The widgets draw it, so it is kept
  /// where they read it.
  var islandMotion: IslandMotion {
    get {
      access(keyPath: \.islandMotion)
      return AppGroup.container.flatMap { AppGroupFile.islandMotion(in: $0).read() } ?? .standard
    }
    set {
      guard let container = AppGroup.container else { return }
      do {
        try withMutation(keyPath: \.islandMotion) { try AppGroupFile.islandMotion(in: container).write(newValue) }
      } catch {
        Logger.notifications.error("Could not keep the island's motion: \(error.localizedDescription)")
        return
      }
      Following.shared.redraw()
      activities.redraw()
      syncLiveActivitiesNow(force: true)
    }
  }

  /// Whether key Live Activity state transitions (waiting, finished, error, limit) play a sound.
  var liveActivitySound: Bool {
    get { soundPreferences.liveActivitySoundEnabled }
    set {
      guard soundPreferences.liveActivitySoundEnabled != newValue else { return }
      soundPreferences.liveActivitySoundEnabled = newValue
      persistSoundPreferences()
      syncAll()
    }
  }

  /// Explicit user override for `scenario`, or nil when following the active theme / built-in default.
  func soundOverride(for scenario: YuyuNotificationSoundScenario) -> KettuNotificationSoundPreset? {
    soundPreferences.override(for: scenario)
  }

  /// Sets or clears (`nil`) the per-scenario sound override and syncs to App Group and hosts.
  func setSoundOverride(
    _ preset: KettuNotificationSoundPreset?,
    for scenario: YuyuNotificationSoundScenario
  ) {
    guard soundPreferences.override(for: scenario) != preset else { return }
    soundPreferences.setOverride(preset, for: scenario)
    persistSoundPreferences()
    syncAll()
  }

  /// Clears all per-scenario manual overrides, restoring built-in defaults or active theme sounds.
  func resetSoundOverrides() {
    guard soundPreferences.hasAnyOverride else { return }
    soundPreferences.resetOverrides()
    persistSoundPreferences()
    syncAll()
  }

  var hasCustomSoundOverrides: Bool {
    soundPreferences.hasAnyOverride
  }

  /// Concrete resolved sound for `scenario` considering user overrides, active theme, and defaults.
  func resolvedSound(for scenario: YuyuNotificationSoundScenario) -> ResolvedNotificationSound {
    soundPreferences.resolvedSound(for: scenario, themeSounds: ThemeSoundManager.shared.currentSnapshot)
  }

  /// Concise trailing value for the Settings › Notifications › Sounds navigation row.
  func soundsSummary(themeName: String?, hasThemeSounds: Bool) -> String {
    let snapshot = ThemeSoundManager.shared.currentSnapshot
    if soundPreferences.allMuted(themeSounds: snapshot) {
      return String(localized: "Muted")
    }
    if soundPreferences.hasAnyOverride {
      return String(localized: "Custom")
    }
    if hasThemeSounds {
      if let themeName, !themeName.isEmpty {
        return themeName
      }
      return String(localized: "Theme")
    }
    return String(localized: "Default")
  }

  /// Titles and text in notifications and the Live Activity, from every host.
  var showDetails: Bool {
    get {
      access(keyPath: \.showDetails)
      return UserDefaults.standard.object(forKey: Self.detailsKey) as? Bool ?? true
    }
    set {
      withMutation(keyPath: \.showDetails) { UserDefaults.standard.set(newValue, forKey: Self.detailsKey) }
      if YuyuBrand.SUBSCRIPTION_NOTICES { keepPushHosts() }
      syncLiveActivitiesNow(force: true)
      syncAll()
    }
  }

  @ObservationIgnored private(set) weak var app: AppModel?
  @ObservationIgnored var subscriptionTap: SubscriptionAlertTap?
  // A standalone account can outlive a cold wake or a switch to another server.
  @ObservationIgnored private nonisolated let answerGeneration = Mutex(0)

  func answerIsCurrent() -> @Sendable () -> Bool {
    let generation = answerGeneration.withLock { $0 }
    return { [self] in answerGeneration.withLock { $0 == generation } }
  }

  @ObservationIgnored private var waiting: [CheckedContinuation<AppModel, Never>] = []
  @ObservationIgnored private var deviceToken: String?
  @ObservationIgnored let activities = LiveActivities()
  @ObservationIgnored private var lastAsks: PendingAsks?
  @ObservationIgnored private var lastOverview: SessionsSnapshot?
  @ObservationIgnored private var backgroundWaits = BackgroundWaits()
  @ObservationIgnored private var lastControlNeedsCount: Int?
  /// The target last sent to each host since launch, so a connection sends it only when it changed.
  @ObservationIgnored private var sent: [String: NotificationsUpdate.Target] = [:]
  @ObservationIgnored private var sentLiveActivitySound: [String: Bool] = [:]
  @ObservationIgnored private var sentLiveActivitySounds: [String: [String: String]] = [:]
  @ObservationIgnored private var inMemorySoundLedger = NotificationSoundLedger()
  @ObservationIgnored private var followed: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private var syncing: Task<Void, Never>?
  @ObservationIgnored private var deferredServicesStarted = false
  /// Whether vendor APNs registration and remote push target delivery are permitted under the active instance policy.
  @ObservationIgnored private var allowsVendorPush = false
  /// Serializes `push-hosts.json` writes and supports synchronous flushing before backgrounding.
  @ObservationIgnored private let pushHostsQueue = DispatchQueue(
    label: "com.anzhiyu.yuyucode.ios.push-hosts", qos: .utility)

  private init() {}

  private static func loadSoundPreferences() -> NotificationSoundPreferences {
    if let container = AppGroup.container,
      let stored = AppGroupFile.notificationSounds(in: container).read()
    {
      return stored
    }
    if let data = UserDefaults.standard.data(forKey: soundPreferencesKey),
      let decoded = try? JSONDecoder().decode(NotificationSoundPreferences.self, from: data)
    {
      return decoded
    }
    return NotificationSoundPreferences()
  }

  private func persistSoundPreferences() {
    if let data = try? JSONEncoder().encode(soundPreferences) {
      UserDefaults.standard.set(data, forKey: Self.soundPreferencesKey)
    }
    if let container = AppGroup.container {
      try? AppGroupFile.notificationSounds(in: container).write(soundPreferences)
    }
  }

  /// Merges the in-memory and App Group recent-alert sound ledgers for cross-channel deduplication.
  func mergedSoundLedger(now: Date = .now) -> NotificationSoundLedger {
    var merged = inMemorySoundLedger
    if let container = AppGroup.container,
      let shared = AppGroupFile.notificationSoundLedger(in: container).read()
    {
      merged.merge(shared, now: now)
    } else {
      merged.prune(now: now)
    }
    inMemorySoundLedger = merged
    return merged
  }

  /// True when a Live Activity alert sound for `notice` was already played recently, so foreground
  /// push presentation suppresses `.sound` and avoids double-ringing.
  func hasRecentLiveActivitySound(for notice: PushNotice, now: Date = .now) -> Bool {
    guard let key = NotificationSoundDedupeKey(notice: notice) else { return false }
    return mergedSoundLedger(now: now).containsMatch(for: key, from: .liveActivity, now: now)
  }

  /// Records a sounded event in both memory and App Group so the counterpart channel does not double-ring.
  func recordSounded(
    _ key: NotificationSoundDedupeKey?,
    source: NotificationSoundLedger.Source,
    now: Date = .now
  ) {
    guard let key else { return }
    var ledger = mergedSoundLedger(now: now)
    ledger.record(key, source: source, now: now)
    inMemorySoundLedger = ledger
    if let container = AppGroup.container {
      try? AppGroupFile.notificationSoundLedger(in: container).write(ledger)
    }
  }

  /// Records that a push notification played a sound so local Live Activity updates stay deduplicated.
  func recordPushSounded(for notice: PushNotice, now: Date = .now) {
    recordSounded(NotificationSoundDedupeKey(notice: notice), source: .push, now: now)
  }

  /// Follows the app's hosts from launch: each connection of one with notifications reads its state
  /// and sends this device's target. Vendor push registration is deferred until policy allows it
  /// (never during unchosen first launch, Local mode, or private internal-egress instances).
  func attach(_ app: AppModel) {
    guard self.app == nil else { return }
    answerGeneration.withLock { $0 += 1 }
    self.app = app
    waiting.forEach { $0.resume(returning: app) }
    waiting = []
    ThemeSoundManager.shared.onSoundsChanged = { [weak self] in
      self?.syncAll()
    }
    UNUserNotificationCenter.current().setNotificationCategories(Self.categories())
    if UIApplication.shared.applicationState == .background {
      startDeferredServices()
    }
  }

  /// Starts Live Activities, notification authorization refresh, host watchers, and sound
  /// preference migration after the first frame commits (or immediately on background push wake).
  func startDeferredServices() {
    guard !deferredServicesStarted, app != nil else { return }
    deferredServicesStarted = true
    // Ensure the dedicated Live Activity decryption key exists in the App Group container.
    _ = try? LiveActivityKeyStore.shared.key()
    activities.start(
      changed: { [weak self] in self?.syncAll() },
      onActivityUpdate: { [weak self] in self?.syncLiveActivitiesNow() })
    Task { await refreshAuthorization() }
    Task { await followHosts() }
    Task { await keepTidy() }
    // Ensure App Group carries sound preferences if they were only stored in UserDefaults before.
    let currentPrefs = soundPreferences
    Task.detached(priority: .utility) {
      if let container = AppGroup.container,
        AppGroupFile.notificationSounds(in: container).read() == nil
      {
        try? AppGroupFile.notificationSounds(in: container).write(currentPrefs)
      }
    }
    // A change of App Lock or Face ID before allowing changes what notifications and Live Activities offer.
    Task {
      var allowing = UserDefaults.standard.bool(forKey: AppLock.allowKey)
      var locking = UserDefaults.standard.bool(forKey: AppLock.unlockKey)
      for await _ in NotificationCenter.default.notifications(named: UserDefaults.didChangeNotification) {
        let nowAllowing = UserDefaults.standard.bool(forKey: AppLock.allowKey)
        let nowLocking = UserDefaults.standard.bool(forKey: AppLock.unlockKey)
        guard nowAllowing != allowing || nowLocking != locking else { continue }
        allowing = nowAllowing
        locking = nowLocking
        UNUserNotificationCenter.current().setNotificationCategories(Self.categories())
        syncLiveActivitiesNow(force: true)
      }
    }
  }

  /// Updates whether vendor APNs push registration and target publishing are permitted for the active instance.
  func updatePolicy(allowsVendorPush: Bool) {
    let changed = self.allowsVendorPush != allowsVendorPush
    self.allowsVendorPush = allowsVendorPush
    if allowsVendorPush {
      UIApplication.shared.registerForRemoteNotifications()
    } else if changed {
      deviceToken = nil
      sent.removeAll()
      keepPushHosts(clearForPolicy: true)
    }
    if changed { syncAll() }
  }

  /// Resets cached per-host notification state when switching server instances.
  func resetForInstanceSwitch() {
    clearSubscriptionAlerts()
    answerGeneration.withLock { $0 += 1 }
    lastOverview = nil
    for task in followed.values { task.cancel() }
    followed.removeAll()
    states.removeAll()
    screenless.removeAll()
    sent.removeAll()
    activities.endAll()
    keepPushHosts()
  }

  /// Prepares Live Activity state and App Group files synchronously BEFORE hosts are told the app
  /// entered the background, eliminating foreground/background dual-write races.
  func prepareForBackground() {
    _ = try? LiveActivityKeyStore.shared.key()
    persistSoundPreferences()
    flushPushHosts()
    syncLiveActivitiesNow(force: true)
    activities.markBackgroundHandover()
  }

  /// The app's model, once its scene made it: an answer that launched the app arrives first.
  func attachedApp() async -> AppModel {
    if let app { return app }
    return await withCheckedContinuation { waiting.append($0) }
  }

  /// Asks iOS for permission the first time; afterwards iOS answers without asking.
  func requestAuthorization() async {
    _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
    await refreshAuthorization()
  }

  /// Back in front: iOS's permission may have changed in Settings, and what was delivered meanwhile
  /// may no longer apply. Immediately resume local ownership and sweep any stale/empty activities.
  func cameForward() async {
    activities.enterForeground()
    await refreshAuthorization()
    await tidy()
  }

  func refreshAuthorization() async {
    #if DEBUG
      if let galleryAuthorization {
        authorization = galleryAuthorization
        return
      }
    #endif
    let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    guard status != authorization else { return }
    authorization = status
    syncAll()
  }

  #if DEBUG
    /// A gallery's permission from iOS and its computers' choices, in place of what iOS and the
    /// computers say.
    @ObservationIgnored private var galleryAuthorization: UNAuthorizationStatus?

    func showGallery(authorization: UNAuthorizationStatus, states: [String: NotificationsState]) {
      galleryAuthorization = authorization
      self.authorization = authorization
      self.states = states
    }
  #endif

  func registered(deviceToken token: Data) {
    guard allowsVendorPush else { return }
    let hex = PushTarget.hex(token)
    guard hex != deviceToken else { return }
    deviceToken = hex
    syncAll()
  }

  /// Changes this device's choices on a host, as its notifications page sets them.
  func setChoices(_ update: NotificationsUpdate, on host: HostModel) async throws {
    guard let remote = host.remote else { return }
    if let choice = update.subscriptionExpiry {
      guard YuyuBrand.SUBSCRIPTION_NOTICES, host.state.isConnected,
        let before = states[host.id], before.choices.subscriptionExpiry != nil,
        savingExpiry.insert(host.id).inserted
      else { throw PushError.unsupported }
      expiryRevision[host.id, default: 0] += 1
      defer {
        savingExpiry.remove(host.id)
        expiryRevision[host.id, default: 0] += 1
      }
      let generation = host.welcomeGeneration
      let response = try await remote.setNotifications(update)
      guard host.state.isConnected, generation == host.welcomeGeneration, app?.host(host.id) === host,
        states[host.id]?.hostId == response.hostId, response.hostId == before.hostId,
        response.choices.subscriptionExpiry == choice
      else { throw PushError.invalidState }
      if update == NotificationsUpdate(subscriptionExpiry: choice) {
        states[host.id]?.choices.subscriptionExpiry = choice
      } else {
        // The per-computer master switch changes all supported choices in a single request.
        states[host.id] = response
      }
    } else {
      let revision = expiryRevision[host.id]
      let response = try await remote.setNotifications(update)
      accept(response, on: host, since: revision)
    }
    keepPushHosts()
  }

  /// A refresh or a change to another switch may have read the previous expiry choice.
  private func accept(_ state: NotificationsState, on host: HostModel, since revision: Int?) {
    var next = state
    if YuyuBrand.SUBSCRIPTION_NOTICES, savingExpiry.contains(host.id) || expiryRevision[host.id] != revision,
      let existing = states[host.id], existing.hostId == state.hostId, state.choices.subscriptionExpiry != nil
    {
      next.choices.subscriptionExpiry = existing.choices.subscriptionExpiry
    }
    states[host.id] = next
  }

  /// Mutes a session on its host, or unmutes it.
  func setMuted(_ muted: Bool, session sessionId: String, on host: HostModel) async throws {
    guard let state = states[host.id] else { return }
    var list = state.choices.muted.filter { $0 != sessionId }
    if muted { list.append(sessionId) }
    try await setChoices(NotificationsUpdate(muted: list), on: host)
  }

  /// The host stops notifying this device, while it can still be told, as before it is removed.
  func forget(_ host: HostModel) async {
    followed.removeValue(forKey: host.id)?.cancel()
    states[host.id] = nil
    sent[host.id] = nil
    sentLiveActivitySound[host.id] = nil
    sentLiveActivitySounds[host.id] = nil
    activities.end(host: host.id)
    if let remote = host.remote, host.state == .connected, host.features.contains(Push.feature) {
      _ = try? await withTimeout(.seconds(3)) { try await remote.setNotifications(NotificationsUpdate(target: .clear)) }
    }
  }

  // MARK: Hosts

  private func followHosts() async {
    while !Task.isCancelled, let app {
      for host in app.hosts where followed[host.id] == nil {
        let updates = host.updates()
        followed[host.id] = Task { [weak self, weak host] in
          if host?.state == .connected { await self?.sync(host) }
          for await update in updates {
            if case .connected = update { await self?.sync(host) }
          }
        }
      }
      let ids = Set(app.hosts.map(\.id))
      for (id, task) in followed where !ids.contains(id) {
        task.cancel()
        followed[id] = nil
        states[id] = nil
      }
      keepPushHosts()
      app.agentInbox.syncClocks(app.hosts)
      await app.nextChange {
        for host in app.hosts { _ = host.clock.measured }
      }
    }
  }

  /// Sends every connected host what changed; a burst of changes, as at launch, sends once.
  func syncAll() {
    guard syncing == nil else { return }
    syncing = Task {
      try? await Task.sleep(for: .milliseconds(300))
      syncing = nil
      guard let app else { return }
      for host in app.hosts where host.state == .connected {
        sent[host.id] = nil
        sentLiveActivitySound[host.id] = nil
        sentLiveActivitySounds[host.id] = nil
        await sync(host)
      }
    }
  }

  /// Reads the host's state, which brings its signing key, and sends the target and the choices
  /// that belong to this device when they differ from what the host has.
  private func sync(_ host: HostModel?) async {
    guard let host, let remote = host.remote, host.features.contains(Push.feature) else { return }
    do {
      let revision = expiryRevision[host.id]
      let generation = host.welcomeGeneration
      var state = try await remote.notifications()
      guard !YuyuBrand.SUBSCRIPTION_NOTICES || (generation == host.welcomeGeneration && app?.host(host.id) === host)
      else { return }
      accept(state, on: host, since: revision)
      keepPushHosts()
      // The desktop app can turn remote access off; the daemon, which has no screen, cannot.
      if let info = try? await host.client.channel.request("host.info", .null),
        case .bool(let app) = info["remoteSwitch"]
      {
        if app { screenless.remove(host.id) } else { screenless.insert(host.id) }
      }
      let target = target(for: host.id)
      let soundMap = soundPreferences.apnsSoundMap(themeSounds: ThemeSoundManager.shared.currentSnapshot)
      var update = NotificationsUpdate()
      if sent[host.id] != target || !state.matches(target) { update.target = target }
      if state.choices.details != showDetails { update.details = showDetails }
      if (state.choices.liveActivityProgress ?? true) != liveActivityProgress {
        update.liveActivityProgress = liveActivityProgress
      }
      if state.choices.liveActivitySound != liveActivitySound && sentLiveActivitySound[host.id] != liveActivitySound {
        update.liveActivitySound = liveActivitySound
      }
      if state.choices.liveActivitySounds != soundMap && sentLiveActivitySounds[host.id] != soundMap {
        update.liveActivitySounds = soundMap
      }
      guard update != NotificationsUpdate() else { return }
      state = try await remote.setNotifications(update)
      guard !YuyuBrand.SUBSCRIPTION_NOTICES || (generation == host.welcomeGeneration && app?.host(host.id) === host)
      else { return }
      accept(state, on: host, since: revision)
      sent[host.id] = target
      sentLiveActivitySound[host.id] = liveActivitySound
      sentLiveActivitySounds[host.id] = soundMap
      keepPushHosts()
    } catch PushError.unsupported {
      states[host.id] = nil
    } catch {
      Logger.notifications.error("Could not set notifications on a host: \(error.localizedDescription)")
    }
  }

  /// What a host should send to: nothing in Local or on a private internal-egress instance, or while iOS
  /// refuses Kettu's notifications, and the same while the APNs token is still to come.
  private func target(for hostId: String) -> NotificationsUpdate.Target {
    if app?.localMode == true || !allowsVendorPush { return .clear }
    switch authorization {
    case .denied: return .clear
    case .notDetermined: return .keep
    default: break
    }
    guard let deviceToken else { return .keep }
    let enabled = liveActivity && ActivityAuthorizationInfo().areActivitiesEnabled
    let liveKey = enabled ? LiveActivityKeyStore.shared.publicKeyBase64URL : nil
    return .set(
      PushTarget(
        token: deviceToken, environment: .current, activityStart: enabled ? activities.startToken : nil,
        activityUpdate: enabled ? activities.updateToken(host: hostId) : nil,
        activityVersion: enabled ? PushTarget.liveActivityVersion : nil,
        activityKey: liveKey))
  }

  /// Keeps the keys of the hosts this device knows where the extensions read them.
  /// Serializes writes on a dedicated queue; when `sync` is true (background transition), flushes
  /// synchronously so `push-hosts.json` is atomically readable before APNs updates arrive.
  private func keepPushHosts(sync: Bool = false, clearForPolicy: Bool = false) {
    #if DEBUG
      if SystemGallery.isOn { return }
    #endif
    guard let app, let folder = AppGroup.container else { return }
    let file = AppGroupFile.pushHosts(in: folder)
    if YuyuBrand.SUBSCRIPTION_NOTICES {
      let policy = SubscriptionPushPolicy(
        details: showDetails, muted: Set(states.values.filter { $0.choices.subscriptionExpiry == false }.map(\.hostId)))
      pushHostsQueue.async {
        let preferences = SubscriptionPushPolicy.file(in: folder)
        if preferences.read() != policy { try? preferences.write(policy) }
      }
    }
    if !allowsVendorPush {
      guard clearForPolicy || app.knownHosts.readout.opened else { return }
      let empty = PushHosts(known: [], liveKeys: [:])
      let work: @Sendable () -> Void = {
        guard file.read() != empty else { return }
        try? file.write(empty)
      }
      if sync { pushHostsQueue.sync(execute: work) } else { pushHostsQueue.async(execute: work) }
      return
    }
    // Nothing is known of the hosts while their file is unread; the keys kept before stay.
    guard let known = app.knownHosts.notificationHosts else { return }
    let visibleHosts = app.hosts
    let ids = Set(visibleHosts.map(\.id))
    let preserveNonEmpty = visibleHosts.isEmpty && !app.allHosts.isEmpty
    let filtered =
      preserveNonEmpty
      ? known.filter { !$0.wasRemoved }
      : known.filter { ids.contains($0.id) }
    let liveKeys = Dictionary(states.map { ($0.key, $0.value.hostKey) }, uniquingKeysWith: { _, last in last })
    let clockOffsets = Dictionary(
      visibleHosts.map { ($0.id, $0.clock.measured) }, uniquingKeysWith: { first, _ in first }
    ).compactMapValues(\.self)
    let read = PushHosts(known: filtered, liveKeys: liveKeys, clockOffsets: clockOffsets)
    let work: @Sendable () -> Void = {
      let existing = file.read()
      let hosts = read.keepingClockOffsets(of: existing)
      if preserveNonEmpty, hosts.hosts.isEmpty, let existing, !existing.hosts.isEmpty {
        return
      }
      guard existing != hosts else { return }
      do {
        try file.write(hosts)
      } catch {
        Logger.notifications.error("Could not keep the hosts' keys: \(error.localizedDescription)")
      }
    }
    if sync {
      pushHostsQueue.sync(execute: work)
    } else {
      pushHostsQueue.async(execute: work)
    }
  }

  /// Synchronously flushes `push-hosts.json` with all known host signing keys before backgrounding.
  func flushPushHosts() {
    keepPushHosts(sync: true)
  }

  /// The host in the app that a notification's host id names.
  func host(signedAs id: String) -> HostModel? {
    guard let app, app.knownHosts.readout.opened,
      let known = app.knownHosts.hosts.first(where: { $0.signingId == id }),
      !known.wasRemoved, !known.belongsElsewhere(signedIn: app.account.signedInId.value),
      let host = app.host(known.id), !host.wasRemoved
    else { return nil }
    return host
  }

  /// Resolves the app host ID for a notification's signing host ID, falling back to App Group
  /// `push-hosts.json` and persisted `KnownHostStore` on cold background wake when `app == nil`.
  private func appHostId(signedAs signingHostId: String) -> String? {
    if app != nil { return host(signedAs: signingHostId)?.id }
    let context = BackgroundResponder.StandaloneContext()
    guard let known = context.store.notificationHosts else { return nil }
    let pushHosts = AppGroup.container.flatMap { AppGroupFile.pushHosts(in: $0).read() }
    do {
      let signedIn = try AccountStore(scope: context.server.storageScope).signedInId()
      return LiveActivityReconciler.resolveAppHostId(
        signingHostId: signingHostId, pushHosts: pushHosts, knownHosts: known, signedIn: signedIn)
    } catch {
      return nil
    }
  }

  // MARK: What is on screen

  /// A session can arrive or become read without changing the host's total badge.
  private var pendingSessionAlerts: [String: Set<String>] = [:]

  /// Clears the notifications that no longer apply and ends Live Activities with nothing waiting,
  /// whenever a host's live lists change.
  private func keepTidy() async {
    var previousNeedsYou = app?.hosts.reduce(0) { $0 + $1.cachedNeedsYouCount } ?? 0
    while !Task.isCancelled, let app {
      await tidy()
      previousNeedsYou = app.hosts.reduce(0) { $0 + $1.cachedNeedsYouCount }
      await app.nextChange {
        for host in app.hosts {
          _ = host.cachedNeedsYouCount
          _ = host.cachedOverviewBadge
          _ = host.isLive
          for id in pendingSessionAlerts[host.id] ?? [] where host.summary(id) == nil {
            _ = host.deletedSessions.contains(id)
          }
        }
      }
      let currentNeedsYou = app.hosts.reduce(0) { $0 + $1.cachedNeedsYouCount }
      // 待审批请求减少（如桌面端刚选完卡片）时立刻整理通知与灵动岛，不再多等 2 秒；
      // 其余常规状态变化保留 2 秒防抖合并，避免流式输出期高频触发主线程 IPC。
      if currentNeedsYou < previousNeedsYou { continue }
      try? await Task.sleep(for: .seconds(2))
    }
  }

  @ObservationIgnored var visibleTaskApprovals: [UUID: TaskRef] = [:]

  /// Whether the workflow a notice is about is the page in front, which shows it already.
  func isInFront(_ notice: PushNotice) -> Bool {
    guard let app, let taskId = notice.taskId, let host = host(signedAs: notice.host) else { return false }
    let task = TaskRef(hostId: host.id, taskId: taskId)
    guard app.selection == nil, app.paths[.home]?.last == .task(task) else { return false }
    return notice.kind != .permission || visibleTaskApprovals.values.contains(task)
  }

  /// Resolves the local session origin and parent-session hint for a push notice so foreground
  /// notification sounds distinguish Bot (`bot_main`) and subtask/subagent turns cleanly.
  func sessionSoundContext(for notice: PushNotice) -> (origin: SessionOrigin?, hasParent: Bool) {
    guard let sessionId = notice.sessionId,
      let host = host(signedAs: notice.host),
      let summary = host.summaries[sessionId]
    else { return (nil, false) }
    return (summary.origin, summary.parentId != nil)
  }

  /// Direct pairings can survive sign-out, so a host sweep alone cannot retire these alerts.
  func clearSubscriptionAlerts(signedBy signer: String? = nil) {
    if signer == nil { subscriptionTap?.cancel() }
    let through = Date.now
    Task {
      let center = UNUserNotificationCenter.current()
      let opener = PushOpener.shared()
      let ids = await center.deliveredNotifications().compactMap { item -> String? in
        guard item.date <= through, let notice = Self.notice(of: item.request.content, opener: opener),
          notice.kind == .subscriptionExpiry, signer == nil || signer == notice.host
        else { return nil }
        return item.request.identifier
      }
      if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
  }

  private func tidy() async {
    guard app != nil else { return }
    let center = UNUserNotificationCenter.current()
    let delivered = await center.deliveredNotifications()
    var pending: [String: Set<String>] = [:]
    if !delivered.isEmpty {
      var stale: [String] = []
      let opener = PushOpener.shared()
      for item in delivered {
        let request = item.request
        guard let notice = Self.notice(of: request.content, opener: opener), notice.typed == nil else { continue }
        guard let host = host(signedAs: notice.host) else {
          // An unreadable pairing file is not evidence that the host was removed.
          if app?.knownHosts.readout.opened == true { stale.append(request.identifier) }
          continue
        }
        if notice.kind == .subscriptionExpiry {
          if notice.subscriptionReplay == true || states[host.id]?.choices.subscriptionExpiry == false {
            stale.append(request.identifier)
          }
          continue
        }
        if let taskId = notice.taskId {
          if host.isLive, host.missing(of: [.tasks]) == nil, !notice.applies(to: host.tasks[taskId]) {
            stale.append(request.identifier)
          }
          continue
        }
        guard !notice.keepsAnswerFeedback, host.isLive, let sessionId = notice.sessionId else { continue }
        let summary = host.summary(sessionId)
        switch notice.kind {
        case .turnEnded, .error:
          if app?.agentInbox.state.canClearNotification(
            notice, hostId: host.id, attention: summary?.attention, deletedSessions: host.deletedSessions) == true
          {
            stale.append(request.identifier)
          } else if notice.inboxItemId == nil {
            pending[host.id, default: []].insert(sessionId)
          }
        case .permission:
          if (summary?.permissionCount ?? 0) == 0 { stale.append(request.identifier) }
        case .routineEnded, .routinePaused, .planLimit, .subscriptionExpiry, .deviceRequest, .deviceJoined:
          break
        }
      }
      if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
    }
    if pendingSessionAlerts != pending { pendingSessionAlerts = pending }
    if activities.hasActive {
      activities.followAgain()
      syncLiveActivitiesNow()
    }
  }

  /// Reconciles the single global authoritative Live Activity from current live host states.
  func syncLiveActivities(asks: PendingAsks, overview: SessionsSnapshot?, force: Bool = false) {
    lastAsks = asks
    lastOverview = overview
    guard let app else { return }
    let activeHosts = app.hosts.filter { !$0.wasRemoved }
    let activeIds = Set(activeHosts.map(\.id))
    let liveIds = Set(activeHosts.filter(\.isLive).map(\.id))
    let appLockEnabled = UserDefaults.standard.bool(forKey: AppLock.unlockKey)
    let requireFaceID = UserDefaults.standard.bool(forKey: AppLock.allowKey) || appLockEnabled
    let knownById = Dictionary(app.knownHosts.hosts.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let dismissed = AppGroup.container.flatMap { AppGroupFile.liveActivity(in: $0).read() } ?? LocalActivitySnapshot()
    // BackgroundWaits compares this observation with lastTurn.endedAt, both on the host clock.
    let now = Date.now
    for host in activeHosts where host.isLive {
      backgroundWaits.note(host.summaries.values, host: host.id, now: host.clock.hostTime(now))
    }
    let draft: LocalActivityDraft? =
      liveActivity
      ? LiveActivityPicker.pickGlobal(
        hosts: activeHosts,
        knownById: knownById,
        states: states,
        asks: asks,
        overview: overview,
        focusedSession: app.focusedSession,
        showDetails: showDetails,
        includeProgress: liveActivityProgress,
        carded: Following.shared.carded,
        requireFaceIDToAllow: requireFaceID,
        blockQuestionOptions: appLockEnabled,
        dismissed: dismissed,
        waits: backgroundWaits, now: now)
      : nil
    activities.syncGlobal(
      draft: draft, liveHostIds: liveIds, activeHostIds: activeIds, enabled: liveActivity, force: force)
    let needsCount = activeHosts.reduce(0) { sum, host in
      sum + host.cachedNeedsYouCount
    }
    if lastControlNeedsCount != needsCount {
      lastControlNeedsCount = needsCount
      ControlCenter.shared.reloadControls(ofKind: "sh.kettu.ios.control.requests")
    }
  }

  /// The final update before background handover uses the same count as the last widget write.
  func syncLiveActivitiesNow(force: Bool = false) {
    syncLiveActivities(asks: lastAsks ?? PendingAsks(), overview: lastOverview, force: force)
  }

  /// A background push: a notification that no longer applies is withdrawn.
  func receivedBackground(_ userInfo: [AnyHashable: Any]) async -> Bool {
    guard let sealed = userInfo["sealed"] as? String, let opener = PushOpener.shared(), let push = opener.open(sealed)
    else { return false }
    guard case .withdraw(let sessionId) = push.kind else { return false }
    let removedNotice = await withdrawDelivered(
      tag: push.tag, signingId: push.host, inboxItemId: push.facts.inboxItemId)
    guard opener.withdrawsWaitingActivity(push) else { return removedNotice }
    var clearedActivity = false
    if let host = host(signedAs: push.host), app?.foreground == true, host.isLive {
      syncLiveActivitiesNow(force: true)
    } else if let hostId = appHostId(signedAs: push.host) {
      // On cold background wake `app` is nil, and while backgrounded the app's own lists may still
      // have the request even if the host counts as live. End any matching waiting Live Activity
      // directly from ActivityKit and App Group metadata.
      clearedActivity = await activities.endWaitingActivityIfWithdrawn(hostId: hostId, sessionId: sessionId)
    }
    activities.cleanupInvalidNow()
    return removedNotice || clearedActivity
  }

  private func withdrawDelivered(tag: String, signingId: String, inboxItemId: String?) async -> Bool {
    let center = UNUserNotificationCenter.current()
    let opener = PushOpener.shared()
    let delivered = await center.deliveredNotifications().map {
      (identifier: $0.request.identifier, notice: Self.notice(of: $0.request.content, opener: opener))
    }
    let known = host(signedAs: signingId).flatMap { app?.agentInbox.state.confirmedNotifications(hostId: $0.id) }
    let ids = InboxReadNotifications.withdrawnIdentifiers(
      tag: tag, signingId: signingId, delivered: delivered, known: known, inboxItemId: inboxItemId)
    if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    return !ids.isEmpty
  }

  /// A quick reply belongs to the notification that presented it, even when the tag is shared.
  @discardableResult
  func removeDelivered(tag: String, inboxItemId: String? = nil) async -> Bool {
    let center = UNUserNotificationCenter.current()
    let opener = PushOpener.shared()
    let ids = await center.deliveredNotifications().map(\.request)
      .filter { request in
        guard let notice = Self.notice(of: request.content, opener: opener) else {
          return inboxItemId == nil && request.identifier == tag
        }
        return notice.shouldRemove(tag: tag, identifier: request.identifier, inboxItemId: inboxItemId)
      }
      .map(\.identifier)
    center.removeDeliveredNotifications(withIdentifiers: ids)
    return !ids.isEmpty
  }

  /// Match the paired computer as well as the message or batch confirmed by the host.
  func clearMessageNotifications(hostId: String, matching read: InboxReadNotifications) async {
    guard let signingId = app?.knownHosts.hosts.first(where: { $0.id == hostId })?.signingId,
      let paired = host(signedAs: signingId)
    else { return }
    let center = UNUserNotificationCenter.current()
    let opener = PushOpener.shared()
    let delivered = await center.deliveredNotifications()
    guard let app, paired.id == hostId, host(signedAs: signingId) === paired else { return }
    let read = app.agentInbox.deferRoutinesUntilListed(read, hostId: hostId)
    let ids = delivered.compactMap { notification -> String? in
      guard let notice = Self.notice(of: notification.request.content, opener: opener),
        read.includes(notice, signingId: signingId, deliveredAt: notification.date),
        app.agentInbox.state.canClearNotification(notice, hostId: hostId)
      else { return nil }
      return notification.request.identifier
    }
    if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
  }

  /// A request can be answered from a widget or Live Activity whose tag differs from the push.
  func removeDelivered(host signingHostId: String, sessionId: String, answeredRequestId: String? = nil) async {
    let center = UNUserNotificationCenter.current()
    let opener = PushOpener.shared()
    let ids = await center.deliveredNotifications().map(\.request)
      .filter { request in
        guard let notice = Self.notice(of: request.content, opener: opener) else { return false }
        return notice.shouldRemove(host: signingHostId, sessionId: sessionId, answeredRequestId: answeredRequestId)
      }
      .map(\.identifier)
    if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
  }

  /// What a notification is about: the notice the extension left, or for one it could not open,
  /// as before the phone was first unlocked, its envelope opened here.
  static func notice(of content: UNNotificationContent, opener: PushOpener? = .shared()) -> PushNotice? {
    if let notice = PushNotice(userInfo: content.userInfo) { return notice }
    guard let sealed = content.userInfo["sealed"] as? String, let push = opener?.open(sealed) else { return nil }
    return PushNotice(push)
  }

  // MARK: Categories

  /// Re-registers all notification action categories in the currently shown language.
  func refreshCategories() {
    UNUserNotificationCenter.current().setNotificationCategories(Self.categories())
  }

  /// 注册全套锁屏通知长按动作分类：
  /// - 权限审批：允许一次（需解锁）/ 打开 / 拒绝（开启审批锁时隐藏允许一次）
  /// - 单选提问（2–3 项）：选第 1/2/3 项（需解锁）/ 打字回答（需解锁）/ 打开
  /// - 自由输入单题提问：打字回答（需解锁）/ 打开
  /// - 会话事件（完成/报错/Routine）：打开 / 静音此会话（后台静默执行）
  /// - Bot 的消息：回复（免解锁）/ 打开 / 静音一小时
  /// - 套餐限额：打开用量页
  static func categories() -> Set<UNNotificationCategory> {
    let allow = UNNotificationAction(
      identifier: PushNotice.allowAction, title: String(localized: "Allow once"), options: [.authenticationRequired],
      icon: UNNotificationActionIcon(templateImageName: "check"))
    let open = UNNotificationAction(
      identifier: PushNotice.openAction, title: String(localized: "Open"), options: [.foreground],
      icon: UNNotificationActionIcon(templateImageName: "external"))
    let deny = UNNotificationAction(
      identifier: PushNotice.denyAction, title: String(localized: "Deny"), options: [.destructive],
      icon: UNNotificationActionIcon(templateImageName: "close"))
    let mute = UNNotificationAction(
      identifier: PushNotice.muteAction, title: String(localized: "Mute session"), options: [],
      icon: UNNotificationActionIcon(templateImageName: "bell-off"))
    let viewArtifact = UNNotificationAction(
      identifier: PushNotice.viewArtifactAction,
      title: String(localized: "View artifact", table: "Yuyu"),
      options: [.foreground],
      icon: UNNotificationActionIcon(templateImageName: "doc"))
    let openUsage = UNNotificationAction(
      identifier: PushNotice.openAction, title: String(localized: "Open Usage"), options: [.foreground],
      icon: UNNotificationActionIcon(templateImageName: "usage"))

    let choice1 = UNNotificationAction(
      identifier: "\(PushNotice.questionOptionPrefix)0", title: String(localized: "Choose 1"),
      options: [.authenticationRequired], icon: UNNotificationActionIcon(templateImageName: "check"))
    let choice2 = UNNotificationAction(
      identifier: "\(PushNotice.questionOptionPrefix)1", title: String(localized: "Choose 2"),
      options: [.authenticationRequired], icon: UNNotificationActionIcon(templateImageName: "check"))
    let choice3 = UNNotificationAction(
      identifier: "\(PushNotice.questionOptionPrefix)2", title: String(localized: "Choose 3"),
      options: [.authenticationRequired], icon: UNNotificationActionIcon(templateImageName: "check"))
    // Require device unlock before sending inline text back into a running session.
    let replyText = UNTextInputNotificationAction(
      identifier: PushNotice.questionReplyAction,
      title: String(localized: "Reply with text…"),
      options: [.authenticationRequired],
      icon: UNNotificationActionIcon(templateImageName: "reply"),
      textInputButtonTitle: String(localized: "Send"),
      textInputPlaceholder: String(localized: "Type an answer…"))

    // Require device unlock before sending a message that can trigger a Bot's granted actions.
    let replyToBot = UNTextInputNotificationAction(
      identifier: PushNotice.botReplyAction, title: String(localized: "Reply"), options: [.authenticationRequired],
      icon: UNNotificationActionIcon(templateImageName: "reply"), textInputButtonTitle: String(localized: "Send"),
      textInputPlaceholder: String(localized: "Message"))
    let quiet = UNNotificationAction(
      identifier: PushNotice.quietAction, title: String(localized: "Mute for 1 hour"), options: [],
      icon: UNNotificationActionIcon(templateImageName: "bell-off"))

    let appLockEnabled = UserDefaults.standard.bool(forKey: AppLock.unlockKey)
    let requireBeforeAllowing = UserDefaults.standard.bool(forKey: AppLock.allowKey)
    let blocksAllow = AppLockState.blocksExternalPermissionAnswer(
      allow: true, appLockEnabled: appLockEnabled, requireBeforeAllowing: requireBeforeAllowing)
    let blocksQuestionOptions = AppLockState.blocksExternalQuestionOption(appLockEnabled: appLockEnabled)
    let blocksQuestionTextReply = AppLockState.blocksExternalQuestionTextReply(
      appLockEnabled: appLockEnabled, requireBeforeAllowing: requireBeforeAllowing)
    let allows = blocksAllow ? [open] : [allow, open]
    let question2Actions: [UNNotificationAction] =
      (blocksQuestionOptions ? [] : [choice1, choice2])
      + (blocksQuestionTextReply ? [] : [replyText]) + [open]
    let question3Actions: [UNNotificationAction] =
      (blocksQuestionOptions ? [] : [choice1, choice2, choice3])
      + (blocksQuestionTextReply ? [] : [replyText]) + [open]
    let questionReplyActions: [UNNotificationAction] = (blocksQuestionTextReply ? [] : [replyText]) + [open]
    return [
      UNNotificationCategory(
        identifier: PushNotice.permissionCategory, actions: allows + [deny], intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.allowOnlyCategory, actions: allows, intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.denyOnlyCategory, actions: [open, deny], intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.question2Category, actions: question2Actions, intentIdentifiers: [],
        options: []),
      UNNotificationCategory(
        identifier: PushNotice.question3Category, actions: question3Actions,
        intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.questionReplyCategory, actions: questionReplyActions, intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.sessionCategory, actions: [open, mute], intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.deliverableCategory, actions: [viewArtifact, open, mute], intentIdentifiers: [],
        options: []),
      UNNotificationCategory(
        identifier: PushNotice.botCategory, actions: [replyToBot, open, quiet], intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: PushNotice.planLimitCategory, actions: [openUsage], intentIdentifiers: [], options: []),
    ]
  }
}

extension HostModel {
  /// The host's lists are what it sent on this connection, not what this device saved.
  var isLive: Bool { state == .connected && cachedAt == nil && loaded }
}

struct TimedOut: Error {}

/// The work's result, or `TimedOut` once `limit` passes first. The work is cancelled then and not
/// waited for, since a request to a host may go on for as long as it has no answer.
func withTimeout<T: Sendable>(
  _ limit: Duration, answer: NotificationAnswerScope? = nil, _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
  try Task.checkCancellation()
  let deadline = ContinuousClock.now + limit
  let (results, first) = AsyncThrowingStream<T, any Error>.makeStream()
  let working = Task {
    do {
      if let answer {
        let result = try await NotificationAnswerScope.$current.withValue((scope: answer, deadline: deadline)) {
          try await work()
        }
        first.yield(result)
      } else {
        first.yield(try await work())
      }
      first.finish()
    } catch {
      first.finish(throwing: error)
    }
  }
  let timer = Task {
    try await Task.sleep(until: deadline, clock: .continuous)
    first.finish(throwing: TimedOut())
  }
  defer {
    working.cancel()
    timer.cancel()
  }
  for try await result in results { return result }
  throw CancellationError()
}

extension Logger {
  nonisolated static let notifications = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "notifications")
}
