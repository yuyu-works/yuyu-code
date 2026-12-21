import SwiftUI
import YuyuKit

extension BotAvatarPreset {
  /// The character's name in a set: each set fills the twelve presets with its own cast.
  func displayLabel(in set: BotAvatarSet) -> String {
    ShownLanguage.resources(of: .main)
      .localizedString(forKey: labelKey(in: set), value: nil, table: "Yuyu")
  }
}

extension BotAvatarPalette {
  /// The palette's localized name, matching the desktop catalog.
  var displayLabel: String {
    ShownLanguage.resources(of: .main)
      .localizedString(forKey: labelKey, value: nil, table: "Yuyu")
  }
}

/// A preset Bot's figure in its set as the desktop draws it, moved the way its state says with the
/// system's own animation: it floats while idle, sways at work, hops when it needs you and bounces
/// when work ends. What floats beside it, such as the question or the sleep marks, holds still.
struct BotFigureView: View {
  let preset: BotAvatarPreset
  let palette: BotAvatarPalette
  var set: BotAvatarSet = .geo
  var outfit: BotAvatarOutfit = .none
  let size: CGFloat
  var status: BotStatus?
  var unread = false
  var quiet = false

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme
  @State private var done = false
  @State private var lift: CGFloat = 0
  @State private var tilt: Double = 0
  @State private var pop: CGFloat = 1

  private enum Motion { case float, sway, hop, bounce }

  /// Only finishing work plays the flourish; an unread result keeps the smile after it.
  private var state: BotFigures.State {
    if done { return .done }
    switch status {
    case .running: return .working
    case .needsYou: return .needs
    case .paused: return .paused
    case .idle, nil: return unread ? .unread : .idle
    }
  }

  private var motion: Motion? {
    guard size >= 20, !quiet, !reduceMotion else { return nil }
    switch state {
    case .idle: return .float
    case .working: return .sway
    case .needs: return .hop
    case .done: return .bounce
    case .paused, .unread: return nil
    }
  }

  var body: some View {
    let figure = BotFigures.figure(set: set, preset: preset, state: state, outfit: outfit, size: size)
    let dark = colorScheme == .dark
    ZStack {
      if let figure {
        BotFigureCanvas(figure: figure, part: .body, palette: palette, preset: preset, dark: dark)
          .equatable()
          .opacity(figure.fade ?? 1)
          .scaleEffect(pop, anchor: .bottom)
          .rotationEffect(.degrees(tilt), anchor: .bottom)
          .offset(y: -lift * size)
        if !figure.beside.isEmpty {
          BotFigureCanvas(figure: figure, part: .beside, palette: palette, preset: preset, dark: dark)
            .equatable()
        }
      }
    }
    .frame(width: size, height: size)
    .allowsHitTesting(false)
    .onChange(of: status) { (old: BotStatus?, new: BotStatus?) in
      done = old == .running && new == .idle
    }
    .task(id: done) { await endFlourish() }
    .task(id: motion) { await move() }
  }

  private func endFlourish() async {
    guard done else { return }
    try? await Task.sleep(for: .milliseconds(1800))
    if !Task.isCancelled { done = false }
  }

  /// Lift is a share of the size, so the motion reads the same on every avatar.
  private func move() async {
    lift = 0
    tilt = 0
    pop = 1
    guard let motion else { return }
    do {
      switch motion {
      case .float:
        // Avatars side by side would otherwise float in step.
        try await Task.sleep(for: .milliseconds(Int.random(in: 0...1200)))
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 1.8)) { lift = 0.014 }
          try await Task.sleep(for: .milliseconds(1800))
          withAnimation(.easeInOut(duration: 1.8)) { lift = 0 }
          try await Task.sleep(for: .milliseconds(1800))
        }
      case .sway:
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 0.55)) { tilt = 2.5 }
          try await Task.sleep(for: .milliseconds(550))
          withAnimation(.easeInOut(duration: 0.55)) { tilt = -2.5 }
          try await Task.sleep(for: .milliseconds(550))
        }
      case .hop:
        while !Task.isCancelled {
          withAnimation(.easeOut(duration: 0.18)) { lift = 0.05 }
          try await Task.sleep(for: .milliseconds(180))
          withAnimation(.easeIn(duration: 0.22)) { lift = 0 }
          try await Task.sleep(for: .milliseconds(2420))
        }
      case .bounce:
        withAnimation(.spring(response: 0.3, dampingFraction: 0.45)) { pop = 1.1 }
        try await Task.sleep(for: .milliseconds(260))
        withAnimation(.spring(response: 0.4, dampingFraction: 0.6)) { pop = 1 }
      }
    } catch {}
  }
}

/// One part of a figure. It draws again only for another figure, palette or theme; the motion
/// moves the drawing as it is.
private struct BotFigureCanvas: View, Equatable {
  enum Part { case body, beside }

  let figure: BotFigures.Figure
  let part: Part
  let palette: BotAvatarPalette
  let preset: BotAvatarPreset
  let dark: Bool

  static func == (a: Self, b: Self) -> Bool {
    a.figure.key == b.figure.key && a.part == b.part && a.palette == b.palette
      && a.preset.resolvedAnimal == b.preset.resolvedAnimal && a.dark == b.dark
  }

  var body: some View {
    let layers = part == .body ? figure.body : figure.beside
    let view = figure.view
    let painter = BotFigures.library.map {
      BotFigurePainter(library: $0, palette: palette, preset: preset, text: Palette.ink3)
    }
    Canvas { context, size in
      guard let painter else { return }
      let scale = size.width / view.width
      context.scaleBy(x: scale, y: scale)
      context.translateBy(x: -view.minX, y: -view.minY)
      painter.draw(layers, in: context)
    }
  }
}
