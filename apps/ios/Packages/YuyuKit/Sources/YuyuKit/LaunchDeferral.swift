import Foundation

/// Defers non-first-frame startup tasks on `@MainActor` until the first frame commits, with a
/// bounded fallback timer so headless or background push wakes still run deferred services.
@MainActor
public final class LaunchDeferral {
  private var flushed = false
  private var queue: [@MainActor () -> Void] = []
  private var fallbackTask: Task<Void, Never>?

  /// True once deferred tasks have been flushed (either after first frame or via fallback).
  public var isFlushed: Bool { flushed }

  /// Number of tasks currently waiting for the first frame to commit.
  public var pendingCount: Int { queue.count }

  public init() {}

  /// Schedules `work` to run once the first frame commits, or immediately if already flushed.
  public func enqueue(_ work: @escaping @MainActor () -> Void) {
    if flushed {
      work()
      return
    }
    queue.append(work)
  }

  /// Starts a one-shot fallback timer so deferred tasks still execute if no UI window ever
  /// renders (for example, a silent push wake in the background).
  public func armFallback(after delay: Duration = .milliseconds(1500)) {
    guard !flushed, fallbackTask == nil else { return }
    fallbackTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled, let self else { return }
      self.flush()
    }
  }

  /// Marks the first frame as committed and drains all queued tasks in FIFO order.
  public func markFirstFrameRendered() {
    flush()
  }

  /// Immediately drains any pending tasks (idempotent).
  public func flush() {
    guard !flushed else { return }
    flushed = true
    fallbackTask?.cancel()
    fallbackTask = nil
    let pending = queue
    queue.removeAll()
    for work in pending {
      work()
    }
  }
}

/// Filters bundled font files against `Info.plist` `UIAppFonts` so fonts already registered by
/// UIKit (such as the 2.5 MB terminal Nerd Font and Outfit) are never re-parsed by CoreText at
/// launch.
public enum LaunchFontFilter {
  /// Returns the subset of `bundleFontNames` that are not already declared in `infoPlistFonts`,
  /// preserving original order.
  public static func fontsToRegister(bundleFontNames: [String], infoPlistFonts: [String]) -> [String] {
    let declared = Set(infoPlistFonts.map { ($0 as NSString).lastPathComponent.lowercased() })
    return bundleFontNames.filter { name in
      !declared.contains((name as NSString).lastPathComponent.lowercased())
    }
  }

  /// Returns true when extra bundled fonts can safely be deferred past the first frame.
  /// Deferral is disabled during onboarding (which displays Frost UI Serif) or whenever an active
  /// theme requests any font family override (for example JetBrains Mono or Frost UI Serif) so the
  /// first frame never caches a fallback system font.
  public static func shouldDeferExtraFonts(
    welcomeFinished: Bool,
    isBench: Bool,
    hasThemeFontOverrides: Bool
  ) -> Bool {
    guard !hasThemeFontOverrides else { return false }
    return welcomeFinished || isBench
  }
}

/// Decides whether theme initialization must load full package catalogs and apply overrides before
/// the first frame, or can take the zero-override built-in fast path and defer disk work.
public enum ThemeBootPolicy {
  /// Returns true when a non-builtin theme (or legacy v1 custom theme selection) requires
  /// synchronous catalog/asset loading before the first frame to avoid a visual flash.
  public static func needsFullCatalogBeforeFirstFrame(
    selectedId: String,
    legacySelectedId: String?
  ) -> Bool {
    if selectedId != YuyuThemeConstants.builtinId { return true }
    if let legacySelectedId, !legacySelectedId.isEmpty, legacySelectedId != YuyuThemeConstants.builtinId {
      return true
    }
    return false
  }

  /// Returns true when clearing theme notification sounds on disk can be skipped during startup
  /// because no theme sound files are staged and the shared snapshot is already built-in/empty.
  public static func needsSoundCleanupOnDisk(
    existingSnapshot: ThemeNotificationSoundsSnapshot?,
    hasStagedThemeFiles: Bool
  ) -> Bool {
    if hasStagedThemeFiles { return true }
    guard let existingSnapshot else { return false }
    return existingSnapshot.themeId != YuyuThemeConstants.builtinId || !existingSnapshot.files.isEmpty
  }
}
