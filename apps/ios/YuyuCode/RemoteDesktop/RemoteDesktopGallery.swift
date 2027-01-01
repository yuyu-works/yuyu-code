#if DEBUG
  import UIKit
  import YuyuKit

  /// Remote Desktop on a painted computer screen, for its controls without a paired computer. A
  /// Debug build launched with `-KettuGallery remote-desktop` opens it as a tap on the entry does;
  /// `-KettuRemoteCursor` names the pointer's shape, or `hidden` for a computer that reports none, and
  /// `-KettuRemoteState` lists what else is different: `displays` for a second one, `controlled` for
  /// another device in control, `windows` for a computer that is no Mac, `clicks` for one that counts
  /// clicks, and `reconnecting` for a connection that went. What is typed or clicked goes into the
  /// file `-KettuRemoteLog` names, if any. None is in a Release build.
  enum RemoteDesktopGallery {
    static var isOn: Bool { UserDefaults.standard.string(forKey: "KettuGallery") == "remote-desktop" }

    /// Whether a state is asked for: one of those above, `slow` for a poor network or `asking` for a
    /// picture that has stopped.
    static func has(_ state: String) -> Bool {
      UserDefaults.standard.string(forKey: "KettuRemoteState")?.split(separator: ",").contains(Substring(state)) == true
    }

    /// A MacBook's, or what `-KettuRemoteScreen` names, such as `1920x1080`.
    static var size: CGSize {
      let sides = UserDefaults.standard.string(forKey: "KettuRemoteScreen")?.split(separator: "x").compactMap {
        Double($0)
      }
      guard let sides, sides.count == 2 else { return CGSize(width: 1512, height: 982) }
      return CGSize(width: sides[0], height: sides[1])
    }

    /// Sample stored shortcuts for staging gallery screenshots (`-KettuRemoteState shortcuts`).
    static func shortcuts(isMac: Bool) -> [RemoteDesktopShortcut] {
      guard
        has("shortcuts") || has("shortcuts12") || has("landscape-long") || has("add-duplicate") || has("edit")
      else { return [] }
      if has("landscape-long") {
        if isMac {
          return [
            RemoteDesktopShortcut.custom(
              id: "u-00000001", name: nil, key: .init(code: "Space", modifiers: [.shift, .meta]), hand: true),
            RemoteDesktopShortcut.custom(
              id: "u-00000002", name: nil, key: .init(code: "Escape", modifiers: [.alt, .meta]), hand: true),
            RemoteDesktopShortcut.custom(
              id: "u-00000003", name: nil, key: .init(code: "KeyK", modifiers: [.ctrl, .alt, .shift, .meta]),
              hand: true),
            RemoteDesktopShortcut.custom(
              id: "u-00000004", name: nil, key: .init(code: "PageDown", modifiers: [.meta]), hand: true),
          ].compactMap { $0 }
        }
        return [
          RemoteDesktopShortcut.custom(
            id: "u-00000001", name: nil, key: .init(code: "Backspace", modifiers: [.ctrl, .shift]), hand: true,
            isMac: false),
          RemoteDesktopShortcut.custom(
            id: "u-00000002", name: nil, key: .init(code: "F12", modifiers: [.meta, .ctrl, .alt, .shift]),
            hand: true, isMac: false),
        ].compactMap { $0 }
      }
      if has("shortcuts12") {
        let presets = RemoteDesktopShortcut.presets(isMac: isMac).prefix(10).compactMap {
          RemoteDesktopShortcut.preset($0.id, isMac: isMac, hand: true)
        }
        let reopen = RemoteDesktopShortcut.custom(
          id: "u-00000001", name: nil,
          key: .init(code: "KeyT", modifiers: isMac ? [.shift, .meta] : [.ctrl, .shift]), hand: true, isMac: isMac)
        let build = RemoteDesktopShortcut.custom(
          id: "u-00000002", name: "Build",
          key: .init(code: "KeyB", modifiers: isMac ? [.meta] : [.ctrl]), hand: true, isMac: isMac)
        return presets + [reopen, build].compactMap { $0 }
      }
      let keepScreenshotAtHand = !has("add") || has("add-duplicate")
      if isMac {
        return [
          RemoteDesktopShortcut.preset("switchApp", isMac: true, hand: true),
          keepScreenshotAtHand ? RemoteDesktopShortcut.preset("screenshot", isMac: true, hand: true) : nil,
          RemoteDesktopShortcut.custom(
            id: "u-00000001", name: nil, key: .init(code: "KeyT", modifiers: [.shift, .meta]), hand: true),
          RemoteDesktopShortcut.preset("lockScreen", isMac: true, hand: true),
          RemoteDesktopShortcut.preset("search", isMac: true, hand: true),
          RemoteDesktopShortcut.custom(
            id: "u-00000002", name: "Build", key: .init(code: "KeyB", modifiers: [.meta]), hand: false),
        ].compactMap { $0 }
      }
      return [
        RemoteDesktopShortcut.preset("switchApp", isMac: false, hand: true),
        keepScreenshotAtHand ? RemoteDesktopShortcut.preset("screenshot", isMac: false, hand: true) : nil,
        RemoteDesktopShortcut.custom(
          id: "u-00000001", name: nil, key: .init(code: "KeyT", modifiers: [.ctrl, .shift]), hand: true, isMac: false),
        RemoteDesktopShortcut.preset("startMenu", isMac: false, hand: true),
        RemoteDesktopShortcut.preset("taskView", isMac: false, hand: true),
        RemoteDesktopShortcut.custom(
          id: "u-00000002", name: "Build", key: .init(code: "KeyB", modifiers: [.ctrl]), hand: false, isMac: false),
      ].compactMap { $0 }
    }

    static var hasEditorState: Bool {
      has("manage") || has("add") || has("add-other") || has("add-duplicate") || has("edit")
    }

    /// Opens the Manage, Add, or Edit sheet directly to a reproducible state for gallery screenshots.
    @MainActor static func stageEditor(for stream: RemoteDesktopStream) {
      let store = stream.shortcuts
      let mac = stream.hostIsMacOS
      store.openEditor()
      guard let editor = store.editor else { return }
      if has("add-duplicate") {
        store.startAdding()
        if mac {
          editor.draft.toggle(.shift)
          editor.draft.toggle(.meta)
          editor.draft.select("Digit4")
        } else {
          editor.draft.toggle(.meta)
          editor.draft.toggle(.shift)
          editor.draft.select("KeyS")
        }
        editor.tab = .lettersAndNumbers
        if let key = editor.draft.key(isMac: mac) {
          editor.name = RemoteDesktopShortcut.recognizedTitle(for: key, mac: mac) ?? ""
        }
        editor.nameEdited = false
        editor.atHand = true
      } else if has("add-other") {
        store.startAdding()
        editor.draft.toggle(mac ? .ctrl : .meta)
        editor.draft.select("Space")
        editor.tab = .other
        if let key = editor.draft.key(isMac: mac) {
          editor.name = RemoteDesktopShortcut.recognizedTitle(for: key, mac: mac) ?? ""
        }
        editor.nameEdited = false
        editor.atHand = true
      } else if has("add") {
        store.startAdding()
        editor.draft.toggle(.shift)
        editor.draft.toggle(.meta)
        editor.draft.select("Digit4")
        editor.tab = .lettersAndNumbers
        if let key = editor.draft.key(isMac: mac) {
          editor.name = RemoteDesktopShortcut.recognizedTitle(for: key, mac: mac) ?? ""
        }
        editor.nameEdited = false
        editor.atHand = true
      } else if has("edit") {
        let custom =
          store.groups.all.first(where: { $0.isCustom && $0.name != nil })
          ?? store.groups.all.first(where: \.isCustom)
        if let custom {
          store.startEditing(custom, title: custom.spokenTitle(mac: mac))
        }
      }
    }

    /// "privacy" adds the tile, "covered" selects it and "uncovered" shows the warning.
    static var privacy: RemoteDesktopPrivacy {
      var privacy = RemoteDesktopPrivacy()
      if has("privacy") || has("covered") || has("uncovered") {
        privacy.ready(.init(names: [RemoteDesktopCapabilities.privacyScreen]))
        if has("covered") { privacy.changed(.on, removable: true) }
        if has("uncovered") { privacy.changed(.failed, removable: false) }
        if has("reconnecting") || has("asking") { privacy.reconnecting() }
      }
      return privacy
    }

    static var cursor: RemoteDesktopCursorState {
      let name = UserDefaults.standard.string(forKey: "KettuRemoteCursor") ?? "arrow"
      return RemoteDesktopCursorState(
        x: 0.46, y: 0.42, visible: name != "hidden",
        shape: RemoteDesktopCursorState.Shape(rawValue: name) ?? .arrow)
    }

    static var targetLandscapeMask: UIInterfaceOrientationMask {
      has("cutout-right") ? .landscapeLeft : .landscapeRight
    }

    static var initialLandscapeMask: UIInterfaceOrientationMask? {
      (has("start-landscape") || has("turns")) ? targetLandscapeMask : nil
    }

    static var hasTurnSequence: Bool {
      has("turn-after-2s") || has("start-landscape") || has("turns") || has("turn-back")
    }

    private static func matches(_ orientation: UIInterfaceOrientation, _ mask: UIInterfaceOrientationMask) -> Bool {
      switch mask {
      case .portrait: orientation == .portrait
      case .landscapeLeft: orientation == .landscapeLeft
      case .landscapeRight: orientation == .landscapeRight
      default: orientation.isLandscape
      }
    }

    private static func orientationName(_ orientation: UIInterfaceOrientation) -> String {
      switch orientation {
      case .portrait: "portrait"
      case .portraitUpsideDown: "portraitUpsideDown"
      case .landscapeLeft: "landscapeLeft"
      case .landscapeRight: "landscapeRight"
      default: "unknown"
      }
    }

    @MainActor static func ensureOrientation(_ mask: UIInterfaceOrientationMask, settleMs: Int = 800) async {
      OrientationLock.requestGalleryOrientation(mask)
      for _ in 0..<20 {
        if matches(OrientationLock.galleryOrientation, mask) { break }
        try? await Task.sleep(for: .milliseconds(100))
        if Task.isCancelled { return }
        OrientationLock.requestGalleryOrientation(mask)
      }
      try? await Task.sleep(for: .milliseconds(settleMs))
    }

    @MainActor static func stageTurns() async {
      if has("turn-after-2s") {
        try? await Task.sleep(for: .seconds(2))
        guard !Task.isCancelled else { return }
        logScrollState(stage: "before-turn")
        await ensureOrientation(targetLandscapeMask, settleMs: 800)
        guard !Task.isCancelled else { return }
        logScrollState(stage: "ready")
      } else if has("start-landscape") {
        await ensureOrientation(targetLandscapeMask, settleMs: 800)
        guard !Task.isCancelled else { return }
        logScrollState(stage: "ready")
      } else if has("turns") {
        await ensureOrientation(targetLandscapeMask, settleMs: 500)
        guard !Task.isCancelled else { return }
        logScrollState(stage: "start-landscape")
        for round in 1...3 {
          await ensureOrientation(.portrait, settleMs: 700)
          guard !Task.isCancelled else { return }
          logScrollState(stage: "round-\(round)-portrait")
          await ensureOrientation(targetLandscapeMask, settleMs: 800)
          guard !Task.isCancelled else { return }
          logScrollState(stage: "round-\(round)-landscape")
        }
        logScrollState(stage: "ready")
      } else if has("turn-back") {
        try? await Task.sleep(for: .milliseconds(900))
        guard !Task.isCancelled else { return }
        scrollShortcutBarHorizontally(to: 140)
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        logScrollState(stage: "scrolled-portrait")
        await ensureOrientation(targetLandscapeMask, settleMs: 800)
        guard !Task.isCancelled else { return }
        logScrollState(stage: "turned-landscape")
        await ensureOrientation(.portrait, settleMs: 800)
        guard !Task.isCancelled else { return }
        logScrollState(stage: "ready")
      }
    }

    @MainActor private static func allScrollViews() -> [UIScrollView] {
      var found: [UIScrollView] = []
      func walk(_ view: UIView) {
        if let scroll = view as? UIScrollView { found.append(scroll) }
        for child in view.subviews { walk(child) }
      }
      for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
        for window in scene.windows where !window.isHidden { walk(window) }
      }
      return found
    }

    @MainActor static func scrollShortcutBarHorizontally(to offsetX: CGFloat) {
      for sv in allScrollViews() where sv.contentSize.width > sv.bounds.width + 1 && sv.bounds.height <= 90 {
        let clamped = min(offsetX, max(0, sv.contentSize.width - sv.bounds.width))
        sv.setContentOffset(CGPoint(x: clamped, y: sv.contentOffset.y), animated: false)
      }
    }

    @MainActor static func logScrollState(stage: String) {
      guard let path = UserDefaults.standard.string(forKey: "KettuRemoteLog") else { return }
      let rectDict: (CGRect) -> [String: Double] = { r in
        ["x": Double(r.origin.x), "y": Double(r.origin.y), "w": Double(r.size.width), "h": Double(r.size.height)]
      }
      let insetsDict: (UIEdgeInsets) -> [String: Double] = { i in
        ["t": Double(i.top), "l": Double(i.left), "b": Double(i.bottom), "r": Double(i.right)]
      }
      let windowSafe: [String: Double] =
        UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .first?.windows.first(where: { !$0.isHidden })
        .map { insetsDict($0.safeAreaInsets) } ?? [:]
      let scrolls: [[String: Any]] = allScrollViews().map { sv in
        let winFrame = sv.convert(sv.bounds, to: nil)
        let firstChild = sv.subviews.first.map { rectDict($0.convert($0.bounds, to: nil)) } ?? [:]
        return [
          "id": String(describing: Unmanaged.passUnretained(sv).toOpaque()),
          "frame": rectDict(sv.frame),
          "winFrame": rectDict(winFrame),
          "bounds": rectDict(sv.bounds),
          "contentOffset": ["x": Double(sv.contentOffset.x), "y": Double(sv.contentOffset.y)],
          "contentSize": ["w": Double(sv.contentSize.width), "h": Double(sv.contentSize.height)],
          "contentInset": insetsDict(sv.contentInset),
          "adjustedContentInset": insetsDict(sv.adjustedContentInset),
          "safeAreaInsets": insetsDict(sv.safeAreaInsets),
          "adjustBehavior": sv.contentInsetAdjustmentBehavior.rawValue,
          "alwaysBounceH": sv.alwaysBounceHorizontal,
          "alwaysBounceV": sv.alwaysBounceVertical,
          "clipsToBounds": sv.clipsToBounds,
          "firstChildWin": firstChild,
        ]
      }
      let payload: [String: Any] = [
        "stage": stage,
        "orientation": orientationName(OrientationLock.galleryOrientation),
        "windowSafeArea": windowSafe,
        "scrollViews": scrolls,
      ]
      guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else { return }
      appendLogLine(data, to: path)
    }

    private static func appendLogLine(_ line: Data, to path: String) {
      if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
      guard let file = FileHandle(forWritingAtPath: path) else { return }
      defer { try? file.close() }
      _ = try? file.seekToEnd()
      try? file.write(contentsOf: line + Data("\n".utf8))
    }

    /// Adds a line with what a computer would have been sent.
    static func log(_ event: RemoteDesktopInputEvent) {
      guard let path = UserDefaults.standard.string(forKey: "KettuRemoteLog"),
        let line = try? JSONEncoder().encode(event.json)
      else { return }
      if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
      guard let file = FileHandle(forWritingAtPath: path) else { return }
      defer { try? file.close() }
      _ = try? file.seekToEnd()
      try? file.write(contentsOf: line + Data("\n".utf8))
    }

    /// A desktop with a window of notes, a menu bar and a dock, all made up.
    static func picture() -> UIImage {
      UIGraphicsImageRenderer(size: size).image { context in
        let sky = CGGradient(
          colorsSpace: CGColorSpaceCreateDeviceRGB(),
          colors: [
            UIColor(red: 0.16, green: 0.28, blue: 0.47, alpha: 1).cgColor,
            UIColor(red: 0.55, green: 0.66, blue: 0.72, alpha: 1).cgColor,
          ] as CFArray, locations: nil)
        if let sky {
          context.cgContext.drawLinearGradient(
            sky, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
        }
        fill(CGRect(x: 0, y: 0, width: size.width, height: 30), UIColor(white: 0.97, alpha: 0.85))
        write("Notes    File    Edit    Format    View    Window    Help", at: CGPoint(x: 26, y: 6), 15, .black)
        write("Tue 09:41", at: CGPoint(x: size.width - 100, y: 6), 15, .black)

        let window = CGRect(x: 230, y: 90, width: 1050, height: 720)
        fill(window, UIColor(white: 0.99, alpha: 1), radius: 14)
        fill(CGRect(x: 230, y: 90, width: 280, height: 720), UIColor(white: 0.94, alpha: 1), radius: 14)
        for (index, color) in [UIColor.systemRed, .systemYellow, .systemGreen].enumerated() {
          fill(CGRect(x: 250 + index * 22, y: 110, width: 13, height: 13), color, radius: 6.5)
        }
        for (index, title) in ["Packing list", "Reading notes", "Garden plan", "Recipes"].enumerated() {
          let row = CGRect(x: 242, y: 148 + index * 62, width: 256, height: 54)
          if index == 1 { fill(row, UIColor.systemYellow.withAlphaComponent(0.55), radius: 9) }
          write(title, at: CGPoint(x: row.minX + 14, y: row.minY + 16), 17, .black, bold: index == 1)
        }
        write("Reading notes", at: CGPoint(x: 552, y: 130), 32, .black, bold: true)
        let lines = [
          "The harbour was quiet before sunrise, and the boats kept their lamps lit.",
          "Three gulls followed the ferry until the second bridge.",
          "Chapter four returns to the lighthouse and the letters found there.",
          "Ask the library whether the second volume came back.",
        ]
        for (index, line) in lines.enumerated() {
          write(line, at: CGPoint(x: 552, y: 200 + CGFloat(index) * 42), 19, UIColor(white: 0.2, alpha: 1))
        }

        let dock = CGRect(x: size.width / 2 - 290, y: size.height - 96, width: 580, height: 78)
        fill(dock, UIColor(white: 1, alpha: 0.42), radius: 20)
        let icons: [UIColor] = [
          .systemBlue, .systemTeal, .systemOrange, .systemPink, .systemGreen, .systemIndigo, .systemBrown,
          .systemGray,
        ]
        for (index, color) in icons.enumerated() {
          fill(
            CGRect(x: dock.minX + 14 + CGFloat(index) * 70, y: dock.minY + 10, width: 58, height: 58), color, radius: 13
          )
        }
      }
    }

    private static func fill(_ rect: CGRect, _ color: UIColor, radius: CGFloat = 0) {
      color.setFill()
      UIBezierPath(roundedRect: rect, cornerRadius: radius).fill()
    }

    private static func write(
      _ text: String, at point: CGPoint, _ size: CGFloat, _ color: UIColor, bold: Bool = false
    ) {
      (text as NSString).draw(
        at: point,
        withAttributes: [
          .font: UIFont.systemFont(ofSize: size, weight: bold ? .bold : .regular), .foregroundColor: color,
        ])
    }
  }
#endif
