import CoreGraphics
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopShortcutLayoutTests {
  typealias Layout = RemoteDesktopControlLayout

  private static let allScreens: [(CGSize, Layout.Insets)] = [
    (.init(width: 256, height: 544), .init(top: 20, bottom: 20)),
    (.init(width: 320, height: 568), .init(top: 20, bottom: 0)),
    (.init(width: 375, height: 667), .init(top: 20, bottom: 0)),
    (.init(width: 390, height: 844), .init(top: 47, bottom: 34)),
    (.init(width: 402, height: 874), .init(top: 62, bottom: 34)),
    (.init(width: 667, height: 375), .init()),
    (.init(width: 844, height: 390), .init(left: 47, bottom: 21, right: 47)),
    (.init(width: 874, height: 402), .init(left: 59, bottom: 21, right: 59)),
    (.init(width: 600, height: 660), .init(top: 24, bottom: 20)),
    (.init(width: 744, height: 1133), .init(top: 24, bottom: 20)),
    (.init(width: 1024, height: 768), .init(top: 24, bottom: 20)),
    (.init(width: 1366, height: 1024), .init(top: 24, bottom: 20)),
  ]

  @Test func emptyShortcutsMatchTheBaseLayoutBitForBit() {
    for (size, safe) in Self.allScreens {
      for cutout in [false, true] {
        for latency in [false, true] {
          let base = Layout(
            size: size, safe: safe, video: CGSize(width: 1920, height: 1080),
            cutoutOnRight: cutout, showsLatency: latency)
          let empty = Layout(
            size: size, safe: safe, video: CGSize(width: 1920, height: 1080),
            cutoutOnRight: cutout, showsLatency: latency, hasShortcuts: false)
          #expect(empty == base)
          #expect(empty.shortcuts == nil)
          #expect(!empty.shortcutsCoversPicture(in: .init()))
          #expect(empty.free.maxY == (empty.form == .sideways ? size.height - safe.bottom : empty.toolbar.minY))
        }
      }
    }
  }

  @Test func bottomToolbarVideoAndLatencyNeverMoveWhenShortcutsAppear() {
    for (size, safe) in Self.allScreens {
      for height: CGFloat in [44, 58] {
        let off = Layout(
          size: size, safe: safe, video: CGSize(width: 1920, height: 1080),
          cutoutOnRight: false, showsLatency: true, hasShortcuts: false)
        for panel in [false, true] {
          for eligible in [false, true] {
            let on = Layout(
              size: size, safe: safe, video: CGSize(width: 1920, height: 1080),
              cutoutOnRight: false, showsLatency: true, hasShortcuts: true,
              shortcutHeight: height, panelOpen: panel, eligible: eligible)
            #expect(on.toolbar == off.toolbar)
            #expect(on.toolbarContent == off.toolbarContent)
            #expect(on.free == off.free)
            #expect(on.covers == off.covers)
            #expect(on.picture(in: .init()) == off.picture(in: .init()))
            #expect(on.latency == off.latency)
            #expect(on.panel == off.panel)
            if panel || !eligible {
              #expect(on.shortcuts == nil)
              #expect(on.leftKey == off.leftKey && on.rightKey == off.rightKey)
            }
          }
        }
      }
    }
  }

  @Test func uprightPhonePlaces44PtStrip8PtAboveToolbarAndShiftsMouseKeysUp52() throws {
    let size = CGSize(width: 402, height: 874)
    let safe = Layout.Insets(top: 62, bottom: 34)
    let video = CGSize(width: 1920, height: 1080)
    let hidden = Layout(size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true)
    let shown = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let strip = try #require(shown.shortcuts)
    #expect(shown.form == .upright)
    #expect(strip == CGRect(x: 0, y: 724, width: 402, height: 44))
    #expect(strip.maxY == shown.toolbar.minY - 8)
    #expect(hidden.leftKey.y - shown.leftKey.y == 52)
    #expect(hidden.rightKey.y - shown.rightKey.y == 52)
    #expect(!strip.intersects(shown.toolbar))
    #expect(!strip.intersects(Layout.area(around: shown.leftKey)))
    #expect(!strip.intersects(Layout.area(around: shown.rightKey)))
    #expect(!strip.intersects(Layout.area(around: shown.middleKey)))
    #expect(!strip.intersects(shown.wheelHit))
    #expect(!strip.intersects(shown.latency))
    #expect(!shown.shortcutsCoversPicture(in: .init()))

    // Large Dynamic Type grows the strip height and shifts mouse keys by height + 8.
    let large = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true,
      hasShortcuts: true, shortcutHeight: 58)
    let tall = try #require(large.shortcuts)
    #expect(tall.height == 58 && tall.maxY == large.toolbar.minY - 8)
    #expect(hidden.leftKey.y - large.leftKey.y == 66)
    #expect(!tall.intersects(Layout.area(around: large.leftKey)))
    #expect(!tall.intersects(Layout.area(around: large.rightKey)))
  }

  @Test func zoomedPictureCoveringUprightStripReportsBackdropNeeded() throws {
    let size = CGSize(width: 402, height: 874)
    let safe = Layout.Insets(top: 62, bottom: 34)
    let video = CGSize(width: 1920, height: 1080)
    let layout = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let strip = try #require(layout.shortcuts)
    #expect(!layout.shortcutsCoversPicture(in: .init()))

    var zoomed = RemoteDesktopViewport(scale: 3)
    zoomed.covers = layout.covers
    zoomed.pan(
      dx: 0, dy: -10_000, videoSize: .init(width: video.width, height: video.height),
      containerSize: .init(width: size.width, height: size.height))
    let picture = layout.picture(in: zoomed)
    #expect(picture.intersects(strip))
    #expect(layout.shortcuts != nil)
    #expect(layout.shortcutsCoversPicture(in: zoomed))
  }

  @Test func sidewaysStripUsesLeftMarginWidth64AndCoversWhenMarginIsNarrowOrZoomed() throws {
    let safe = Layout.Insets(left: 59, bottom: 21, right: 59)
    // Tall 4:3 picture leaves wide black margins on both sides.
    let tallVideo = CGSize(width: 536, height: 402)
    let cutoutLeft = Layout(
      size: CGSize(width: 874, height: 402), safe: safe, video: tallVideo,
      cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let leftColumn = try #require(cutoutLeft.shortcuts)
    #expect(cutoutLeft.form == .sideways && leftColumn.width == 64 && leftColumn.minX == 59)
    #expect(!cutoutLeft.shortcutsCoversPicture(in: .init()))
    #expect(!leftColumn.intersects(Layout.area(around: cutoutLeft.leftKey)))
    #expect(!leftColumn.intersects(cutoutLeft.toolbar))
    #expect(!leftColumn.intersects(cutoutLeft.latency))

    // Cutout on right mirrors the right-toolbar round-edge inset (8pt on left).
    let cutoutRight = Layout(
      size: CGSize(width: 874, height: 402), safe: safe, video: tallVideo,
      cutoutOnRight: true, showsLatency: true, hasShortcuts: true)
    let edgeColumn = try #require(cutoutRight.shortcuts)
    #expect(edgeColumn.width == 64 && edgeColumn.minX == 8)
    #expect(!cutoutRight.shortcutsCoversPicture(in: .init()))

    // Narrow 16:9 landscape on iPhone SE: strip stays visible at width 64 and requests dark backdrop.
    let se = Layout(
      size: CGSize(width: 667, height: 375), safe: .init(), video: CGSize(width: 1920, height: 1080),
      cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let seColumn = try #require(se.shortcuts)
    #expect(seColumn.width == 64 && seColumn.minX == 0)
    #expect(se.shortcutsCoversPicture(in: .init()))
    #expect(!seColumn.intersects(Layout.area(around: se.leftKey)))
    #expect(!seColumn.intersects(se.toolbar))

    // Zoomed sideways also keeps the strip and requests dark backdrop.
    #expect(cutoutLeft.shortcutsCoversPicture(in: .init(scale: 2)))
  }

  @Test(arguments: [
    CGSize(width: 600, height: 660), CGSize(width: 744, height: 1133), CGSize(width: 1024, height: 768),
    CGSize(width: 1366, height: 1024),
  ])
  func tabletPlacesStrip8PtAboveCenteredToolbarWithoutOverlappingControls(_ size: CGSize) throws {
    let layout = Layout(
      size: size, safe: .init(top: 24, bottom: 20), video: CGSize(width: 1920, height: 1080),
      cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let strip = try #require(layout.shortcuts)
    #expect(layout.form == .roomy)
    #expect(strip.minX == layout.toolbar.minX && strip.width == layout.toolbar.width)
    #expect(strip.height == 44 && strip.maxY == layout.toolbar.minY - 8)
    #expect(!strip.intersects(layout.toolbar))
    #expect(!strip.intersects(layout.latency))
    #expect(!strip.intersects(Layout.area(around: layout.leftKey)))
    #expect(!strip.intersects(Layout.area(around: layout.rightKey)))
    #expect(!strip.intersects(Layout.area(around: layout.middleKey)))
    #expect(!strip.intersects(layout.wheelHit))
  }

  @Test func stripHidesForPanelTypingDictatingViewOnlyDisconnectedAndLocked() {
    let size = CGSize(width: 390, height: 844)
    let safe = Layout.Insets(top: 47, bottom: 34)
    let video = CGSize(width: 1920, height: 1080)
    let live = RemoteDesktopShortcutInput(canControl: true, connection: .connected, foreground: true, session: nil)
    let viewOnly = RemoteDesktopShortcutInput(canControl: false, connection: .connected, foreground: true, session: nil)
    let offline = RemoteDesktopShortcutInput(
      canControl: true, connection: .reconnecting, foreground: true, session: nil)
    let background = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: false, session: nil)

    #expect(live.visible(typing: false, dictating: false, panelOpen: false))
    #expect(!live.visible(typing: true, dictating: false, panelOpen: false))
    #expect(!live.visible(typing: false, dictating: true, panelOpen: false))
    #expect(!live.visible(typing: false, dictating: false, panelOpen: true))
    #expect(!viewOnly.visible(typing: false, dictating: false, panelOpen: false))
    #expect(!offline.visible(typing: false, dictating: false, panelOpen: false))
    #expect(!background.visible(typing: false, dictating: false, panelOpen: false))

    // In panelOpen, shortcutInput.enabled stays true so the Actions panel row can still send shortcuts.
    #expect(live.enabled && !viewOnly.enabled && !offline.enabled && !background.enabled)

    let shown = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true,
      hasShortcuts: true, panelOpen: false, eligible: true)
    let panelOpen = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true,
      hasShortcuts: true, panelOpen: true, eligible: true)
    let ineligible = Layout(
      size: size, safe: safe, video: video, cutoutOnRight: false, showsLatency: true,
      hasShortcuts: true, panelOpen: false, eligible: false)
    #expect(shown.shortcuts != nil && panelOpen.shortcuts == nil && ineligible.shortcuts == nil)
  }

  @Test func compactAndFoldedPhonesKeepNonOverlappingTargets() throws {
    for size in [CGSize(width: 256, height: 544), CGSize(width: 320, height: 568), CGSize(width: 344, height: 882)] {
      let layout = Layout(
        size: size, safe: .init(top: 20, bottom: 20), video: CGSize(width: 1920, height: 1200),
        cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
      let strip = try #require(layout.shortcuts)
      let screen = CGRect(origin: .zero, size: size)
      #expect(screen.contains(strip))
      #expect(strip.height >= 44 && strip.maxY == layout.toolbar.minY - 8)
      #expect(!strip.intersects(layout.toolbar))
      #expect(!strip.intersects(Layout.area(around: layout.leftKey)))
      #expect(!strip.intersects(Layout.area(around: layout.rightKey)))
      #expect(!strip.intersects(Layout.area(around: layout.middleKey)))
      #expect(!strip.intersects(layout.wheelHit))
    }
  }

  @Test func compactLandscapeKeycapsFitInside58Points() {
    typealias Cap = RemoteDesktopShortcutCapLayout
    let width: CGFloat = 58
    let spacing: CGFloat = 1.5
    let baseIcon: CGFloat = 15

    // 1. ⇧⌘Space: splits into two lines (modifiers above, Space below) with no shrinking needed.
    let shiftCmdSpace = Cap.mac(
      modifierWidths: [15, 15], mainWidth: 38, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(shiftCmdSpace == .init(twoLines: true, iconSize: 15, mainScale: 1))

    // 2. ⌥⌘Esc: fits on one line at standard size, splits cleanly to two lines at larger text.
    let optCmdEsc = Cap.mac(
      modifierWidths: [15, 15], mainWidth: 22, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(optCmdEsc == .init(twoLines: false, iconSize: 15, mainScale: 1))
    let optCmdEscLarge = Cap.mac(
      modifierWidths: [15, 15], mainWidth: 28, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(optCmdEscLarge == .init(twoLines: true, iconSize: 15, mainScale: 1))

    // 3. ⌃⌥⇧⌘K: four icons shrink to fit 58pt (staying >= 11), K sits cleanly on row 2.
    let fourModK = Cap.mac(
      modifierWidths: [15, 15, 15, 15], mainWidth: 9, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(fourModK.twoLines && fourModK.iconSize >= 11 && fourModK.iconSize < 15 && fourModK.mainScale == 1)
    let fourModRowWidth = 60 * (fourModK.iconSize / baseIcon) + 3 * spacing
    #expect(fourModRowWidth <= width + 0.001)
    let flooredIcons = Cap.mac(
      modifierWidths: [22, 22, 22, 22], mainWidth: 9, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(flooredIcons.twoLines && flooredIcons.iconSize == 11)

    // 4. ⌘PageDown: two lines, PageDown scales down within >= 0.75 to fit inside 58pt.
    let cmdPageDown = Cap.mac(
      modifierWidths: [15], mainWidth: 64, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(cmdPageDown.twoLines && cmdPageDown.iconSize == 15)
    #expect(cmdPageDown.mainScale >= 0.75 && cmdPageDown.mainScale < 1)
    #expect(64 * cmdPageDown.mainScale <= width + 0.001)
    let flooredMain = Cap.mac(
      modifierWidths: [15], mainWidth: 100, spacing: spacing, availableWidth: width, iconSize: baseIcon)
    #expect(flooredMain.twoLines && flooredMain.mainScale == 0.75)

    // 5. Ctrl+Shift+Backspace: breaks after Shift+ into "Ctrl+Shift+" / "Backspace" and scales to fit 58pt.
    let winBackspaceKey = RemoteDesktopShortcut.Key(code: "Backspace", modifiers: [.ctrl, .shift])
    let winBackspaceSegs = Cap.windowsSegments(for: winBackspaceKey, space: "Space")
    #expect(winBackspaceSegs == ["Ctrl+", "Shift+", "Backspace"])
    let winBackspaceWidths: [CGFloat] = [31, 37, 66]
    let winBackspace = Cap.windows(segmentWidths: winBackspaceWidths, availableWidth: width)
    #expect(winBackspace.breakAt == 2 && winBackspace.scale >= 0.6 && winBackspace.scale < 1)
    #expect(winBackspaceSegs[..<2].joined() == "Ctrl+Shift+" && winBackspaceSegs[2...].joined() == "Backspace")
    #expect((31 + 37) * winBackspace.scale <= width + 0.001 && 66 * winBackspace.scale <= width + 0.001)

    // 6. Win+Ctrl+Alt+Shift+F12: picks the narrowest split ("Win+Ctrl+" / "Alt+Shift+F12") and scales to fit 58pt.
    let winFourModKey = RemoteDesktopShortcut.Key(code: "F12", modifiers: [.meta, .ctrl, .alt, .shift])
    let winFourModSegs = Cap.windowsSegments(for: winFourModKey, space: "Space")
    #expect(winFourModSegs == ["Win+", "Ctrl+", "Alt+", "Shift+", "F12"])
    let winFourModWidths: [CGFloat] = [31, 31, 25, 37, 21]
    let winFourMod = Cap.windows(segmentWidths: winFourModWidths, availableWidth: width)
    #expect(winFourMod.breakAt == 2 && winFourMod.scale >= 0.6 && winFourMod.scale < 1)
    #expect(winFourModSegs[..<2].joined() == "Win+Ctrl+" && winFourModSegs[2...].joined() == "Alt+Shift+F12")
    #expect((31 + 31) * winFourMod.scale <= width + 0.001 && (25 + 37 + 21) * winFourMod.scale <= width + 0.001)

    // Short single-line chord and bare Win stay on one line at full scale; huge chords clamp at 0.6.
    #expect(Cap.windows(segmentWidths: [31, 10], availableWidth: width) == .init(breakAt: nil, scale: 1))
    #expect(Cap.windowsSegments(for: .init(code: "MetaLeft"), space: "Space") == ["Win"])
    #expect(Cap.windows(segmentWidths: [80, 120], availableWidth: width) == .init(breakAt: 1, scale: 0.6))
  }

  @Test func horizontalStripWidensOverflowingCapsToPeekAtEdge() {
    typealias Cap = RemoteDesktopShortcutCapLayout
    let gap: CGFloat = 6
    let padding: CGFloat = 8
    let rooms: [CGFloat] = [375, 393, 430]

    func peekingFraction(widths: [CGFloat], room: CGFloat) -> CGFloat? {
      var x = padding
      for width in widths {
        let seen = (room - x) / width
        if seen > 0 && seen < 1 { return seen }
        x += width + gap
        if x >= room { break }
      }
      return nil
    }

    // 1 and 3 caps fit inside 375, 393, and 430 without changing any width.
    let one: [CGFloat] = [84]
    let three: [CGFloat] = [84, 112, 76]
    for room in rooms {
      #expect(Cap.stripWidths(natural: one, room: room, gap: gap, padding: padding) == one)
      #expect(Cap.stripWidths(natural: three, room: room, gap: gap, padding: padding) == three)
    }

    // 5 caps on SE 375 where the 4th cap naturally sits flush at the right edge (~92% visible):
    // stripWidths widens every cap uniformly so the trailing visible cap peeks 30%–70%.
    let seFive: [CGFloat] = [84, 112, 76, 84, 84]
    let seResult = Cap.stripWidths(natural: seFive, room: 375, gap: gap, padding: padding)
    let seExtras = zip(seResult, seFive).map { $0 - $1 }
    #expect(seExtras.allSatisfy { $0 == seExtras[0] && $0 > 0 && $0 <= 32 })
    let seSeen = peekingFraction(widths: seResult, room: 375)
    #expect(seSeen.map { (0.3...0.7).contains($0) } == true)

    // 5 and 12 overflowing caps across 375, 393, and 430 widths: uniform 0...32 extra and 30%–70% peek.
    let twelve: [CGFloat] = [84, 112, 76, 84, 84, 96, 68, 104, 80, 92, 72, 88]
    for natural in [seFive, twelve] {
      for room in rooms {
        let fitted = Cap.stripWidths(natural: natural, room: room, gap: gap, padding: padding)
        let extras = zip(fitted, natural).map { $0 - $1 }
        #expect(extras.allSatisfy { $0 == extras[0] && $0 >= 0 && $0 <= 32 })
        let seen = peekingFraction(widths: fitted, room: room)
        #expect(seen.map { (0.3...0.7).contains($0) } == true)
      }
    }

    // When natural widths already peek within 30%–70%, extra is 0 and widths stay untouched.
    let alreadyPeeking: [CGFloat] = [90, 110, 100, 100, 80]
    #expect(Cap.stripWidths(natural: alreadyPeeking, room: 375, gap: gap, padding: padding) == alreadyPeeking)

    // When no extra in 0...32 can land in 30%–70%, falls back cleanly to natural widths.
    let unfixable: [CGFloat] = [2000, 2000]
    #expect(Cap.stripWidths(natural: unfixable, room: 375, gap: gap, padding: padding) == unfixable)
  }

  @Test func sidewaysColumnRectAndUprightRowPlacementStayConsistentAcrossTurns() throws {
    typealias Cap = RemoteDesktopShortcutCapLayout
    let video = CGSize(width: 1512, height: 982)
    let portraitSafe = Layout.Insets(top: 62, bottom: 34)
    let landscapeSafe = Layout.Insets(left: 62, bottom: 20, right: 62)

    // iPhone 17 Pro portrait (402x874) -> landscape cutout-left (874x402) -> cutout-right -> portrait.
    let upright = Layout(
      size: CGSize(width: 402, height: 874), safe: portraitSafe, video: video,
      cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let uprightStrip = try #require(upright.shortcuts)
    #expect(uprightStrip == CGRect(x: 0, y: 724, width: 402, height: 44))

    let leftCutout = Layout(
      size: CGSize(width: 874, height: 402), safe: landscapeSafe, video: video,
      cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let leftColumn = try #require(leftCutout.shortcuts)
    #expect(leftColumn == CGRect(x: 62, y: 20, width: 64, height: 362))
    #expect(leftColumn.minX == landscapeSafe.left && leftColumn.maxX <= leftCutout.toolbar.minX)

    let rightCutout = Layout(
      size: CGSize(width: 874, height: 402), safe: landscapeSafe, video: video,
      cutoutOnRight: true, showsLatency: true, hasShortcuts: true)
    let rightColumn = try #require(rightCutout.shortcuts)
    #expect(rightColumn == CGRect(x: 8, y: 20, width: 64, height: 362))
    #expect(rightColumn.minX == 8 && rightColumn.maxX <= rightCutout.toolbar.minX)

    // iPhone SE (no safe area) landscape column hugs x = 0 with 8pt top/bottom clearance.
    let seSideways = Layout(
      size: CGSize(width: 667, height: 375), safe: .init(), video: video,
      cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
    let seColumn = try #require(seSideways.shortcuts)
    #expect(seColumn == CGRect(x: 0, y: 8, width: 64, height: 359))

    // Upright row placement always starts the first cap at leading padding (8pt) with consistent total width.
    let five: [CGFloat] = [84, 112, 76, 84, 84]
    let row402 = Cap.stripRow(natural: five, room: uprightStrip.width, gap: 6, padding: 8)
    #expect(row402.origins.first == 8)
    #expect(row402.widths.count == five.count && row402.origins.count == five.count)
    #expect(row402.totalWidth == (row402.origins.last ?? 0) + (row402.widths.last ?? 0) + 8)
    for i in 1..<row402.origins.count {
      #expect(row402.origins[i] == row402.origins[i - 1] + row402.widths[i - 1] + 6)
    }

    // Empty row returns zero total width and empty arrays.
    #expect(Cap.stripRow(natural: [], room: 402) == .init(origins: [], widths: [], totalWidth: 0))
  }

  @Test func verticalCaptionMatchesHarmonyWrappingAcrossLengthsScriptsAndLargeText() {
    typealias Cap = RemoteDesktopShortcutCapLayout
    // 2, 3, 4 CJK chars stay on one line when four fit.
    #expect(Cap.verticalCaption("保存") == "保存")
    #expect(Cap.verticalCaption("全屏化") == "全屏化")
    #expect(Cap.verticalCaption("切换应用") == "切换应用")
    #expect(Cap.verticalCaption("锁定屏幕") == "锁定屏幕")
    // 5 CJK chars break 2+3 instead of 4+1.
    #expect(Cap.verticalCaption("任务管理器") == "任务\n管理器")
    // 6..8 CJK chars break 4+rest; 9+ stay untouched.
    #expect(Cap.verticalCaption("截取选定区域") == "截取选定\n区域")
    #expect(Cap.verticalCaption("截取整个大屏幕") == "截取整个\n大屏幕")
    #expect(Cap.verticalCaption("重开关掉的标签页") == "重开关掉\n的标签页")
    #expect(Cap.verticalCaption("一二三四五六七八九") == "一二三四五六七八九")
    // Large text (four chars no longer fit on one line) leaves every length untouched.
    #expect(Cap.verticalCaption("任务管理器", fitsFour: false) == "任务管理器")
    #expect(Cap.verticalCaption("截取选定区域", fitsFour: false) == "截取选定区域")
    #expect(Cap.verticalCaption("切换应用", fitsFour: false) == "切换应用")
    // English and mixed CJK/Latin strings stay untouched.
    #expect(Cap.verticalCaption("Switch app") == "Switch app")
    #expect(Cap.verticalCaption("Capture a selection") == "Capture a selection")
    #expect(Cap.verticalCaption("AI助手") == "AI助手")
    #expect(Cap.verticalCaption("打开Safari") == "打开Safari")
    #expect(Cap.verticalCaption("任务管理器2") == "任务管理器2")
  }
}
