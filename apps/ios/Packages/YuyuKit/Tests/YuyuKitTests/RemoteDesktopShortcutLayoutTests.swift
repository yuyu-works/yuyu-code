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
          for mouse in [false, true] {
            let base = Layout(
              size: size, safe: safe, video: CGSize(width: 1920, height: 1080),
              cutoutOnRight: cutout, showsLatency: latency, showsMouseKeys: mouse)
            let empty = Layout(
              size: size, safe: safe, video: CGSize(width: 1920, height: 1080),
              cutoutOnRight: cutout, showsLatency: latency, hasShortcuts: false, showsMouseKeys: mouse)
            #expect(empty == base)
            #expect(empty.shortcuts == nil)
            #expect(!empty.shortcutsCoversPicture(in: .init()))
            #expect(empty.free.maxY == (empty.form == .sideways ? size.height - safe.bottom : empty.toolbar.minY))
          }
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
}
