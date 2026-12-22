import PhotosUI
import SwiftUI
import UIKit
import YuyuKit

/// Twelve built-in characters in a set (geometric monsters, which can wear an outfit, or plush
/// blobs), monograms and uploaded photos.
struct BotAvatarPickerSheet: View {
  enum Mode: String, CaseIterable {
    case animal
    case monogram
    case photo

    var title: Text {
      switch self {
      case .animal: Text("Characters", tableName: "Yuyu")
      case .monogram: Text("Letters")
      case .photo: Text("Photo")
      }
    }
  }

  let initialAvatar: BotAvatar
  let botName: String
  /// 已有 Bot 时传入以支持直接上传自定义照片；新建 Bot 尚无 ID 时为 nil。
  var host: HostModel? = nil
  var botId: String? = nil
  let onPicked: (BotAvatar) -> Void

  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @State private var previewPokeToken = 0
  @State private var mode: Mode
  @State private var preset: BotAvatarPreset
  @State private var palette: BotAvatarPalette
  /// The set and outfit as stored, ids only a newer app draws included, so Done keeps them.
  @State private var set: String
  @State private var outfit: String
  /// The outfit put away while trying the plush set, which wears none.
  @State private var worn: String?
  @State private var monogramText: String
  @State private var selectedPhotoItem: PhotosPickerItem?
  @State private var photoPickerPresented = false
  @State private var uploadedAvatar: BotAvatar?
  @State private var uploading = false
  @State private var failure: String?

  init(
    initialAvatar: BotAvatar,
    botName: String,
    host: HostModel? = nil,
    botId: String? = nil,
    onPicked: @escaping (BotAvatar) -> Void
  ) {
    self.initialAvatar = initialAvatar
    self.botName = botName
    self.host = host
    self.botId = botId
    self.onPicked = onPicked
    var look = (set: BotAvatarSet.geo.rawValue, outfit: BotAvatarOutfit.none.rawValue)
    if case .preset(_, _, let set, let outfit) = initialAvatar {
      look = (set ?? look.set, outfit ?? look.outfit)
    }
    _set = State(initialValue: look.set)
    _outfit = State(initialValue: look.outfit)
    _worn = State(initialValue: look.outfit)
    switch initialAvatar {
    case .preset(let p, let pal, _, _):
      _mode = State(initialValue: .animal)
      _preset = State(initialValue: p.resolvedAnimal)
      _palette = State(initialValue: pal)
      _monogramText = State(initialValue: String(botName.prefix(2)).uppercased())
    case .monogram(let text, let pal):
      _mode = State(initialValue: .monogram)
      _preset = State(initialValue: .fox)
      _palette = State(initialValue: pal)
      _monogramText = State(initialValue: text)
    case .image:
      _mode = State(initialValue: host != nil && botId != nil ? .photo : .animal)
      _preset = State(initialValue: .fox)
      _palette = State(initialValue: .fox)
      _monogramText = State(initialValue: String(botName.prefix(2)).uppercased())
    }
  }

  private var previewAvatar: BotAvatar {
    switch mode {
    case .animal:
      .preset(preset: preset, palette: palette, set: set, outfit: outfit)
    case .monogram:
      .monogram(
        text: monogramText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "B" : monogramText,
        palette: palette)
    case .photo:
      uploadedAvatar ?? initialAvatar
    }
  }

  private var canPokePreview: Bool {
    guard mode == .animal else { return false }
    return BotAvatarMotionPolicy(
      size: 84,
      surface: .hero,
      interactive: true,
      reduceMotion: reduceMotion,
      isVisible: true,
      isAppActive: scenePhase == .active
    ).allowsInteraction
  }

  private var previewAccessibilityLabel: String {
    switch mode {
    case .animal:
      return "\(preset.displayLabel(in: shown.drawnSet)), \(palette.displayLabel)"
    case .monogram:
      let letters = monogramText.trimmingCharacters(in: .whitespacesAndNewlines)
      return "\(letters.isEmpty ? "B" : letters), \(palette.displayLabel)"
    case .photo:
      return botName.isEmpty
        ? String(localized: "Photo", bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
        : botName
    }
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 18) {
          BotAvatarView(
            avatar: previewAvatar,
            size: 84,
            host: host,
            botId: botId,
            fallbackName: botName,
            ground: Palette.app,
            surface: .hero,
            interactive: true,
            pokeTrigger: previewPokeToken,
            accessibilityHidden: false
          )
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: previewAccessibilityLabel))
          .accessibilityAddTraits(.isImage)
          .modifier(
            BotPokeAccessibilityActionModifier(enabled: canPokePreview) {
              previewPokeToken &+= 1
            }
          )
          .padding(.top, 8)

          Picker("Style", selection: $mode) {
            Mode.animal.title.tag(Mode.animal)
            Mode.monogram.title.tag(Mode.monogram)
            if host != nil && botId != nil {
              Mode.photo.title.tag(Mode.photo)
            }
          }
          .pickerStyle(.segmented)
          .padding(.horizontal, 16)

          if mode == .animal || mode == .monogram {
            palettePicker
          }

          switch mode {
          case .animal:
            setPicker
            animalGrid
            outfitPicker
          case .monogram:
            monogramEditor
          case .photo:
            photoUploader
          }
        }
        .padding(.bottom, 24)
      }
      .background(Palette.app)
      .navigationTitle("Bot avatar")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            onPicked(previewAvatar)
            dismiss()
          }
          .disabled(uploading)
        }
      }
      .onChange(of: selectedPhotoItem) { _, item in
        if let item { uploadPhoto(item) }
      }
      .failureAlert($failure)
    }
    .presentationDetents([.large])
  }

  private var palettePicker: some View {
    HStack(spacing: 12) {
      ForEach(BotAvatarPalette.allCases, id: \.self) { pal in
        let selected = pal == palette
        Button {
          palette = pal
        } label: {
          Circle()
            .fill(pal.swatchColor)
            .frame(width: 28, height: 28)
            .overlay {
              if selected {
                Circle().strokeBorder(.white, lineWidth: 2).padding(2)
              }
            }
            .overlay {
              if selected {
                Circle().strokeBorder(pal.swatchColor, lineWidth: 1.5).padding(-2)
              }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: pal.displayLabel))
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
    .padding(.horizontal, 16)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: lookLabel(BotAvatarPalette.groupLabelKey)))
  }

  /// What Done saves draws in; an id only a newer app draws shows as a geometric monster.
  private var shown: BotAvatar { .preset(preset: preset, palette: palette, set: set, outfit: outfit) }

  /// Plush blobs wear nothing, so trying them puts the outfit away, and back with the monsters it
  /// goes on again.
  private func choose(_ next: BotAvatarSet) {
    if next == .blob {
      worn = outfit
      outfit = BotAvatarOutfit.none.rawValue
    } else {
      outfit = worn ?? BotAvatarOutfit.none.rawValue
    }
    set = next.rawValue
  }

  private func lookLabel(_ key: String) -> String {
    ShownLanguage.resources(of: .main).localizedString(forKey: key, value: nil, table: "Yuyu")
  }

  private func sectionTitle(_ key: String) -> some View {
    Text(verbatim: lookLabel(key))
      .font(Typography.scaled(13, .medium, relativeTo: .footnote))
      .foregroundStyle(Palette.ink2)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 20)
  }

  private var setPicker: some View {
    VStack(spacing: 8) {
      sectionTitle(BotAvatarSet.groupLabelKey)
      Picker(
        lookLabel(BotAvatarSet.groupLabelKey),
        selection: Binding(get: { shown.drawnSet }, set: { choose($0) })
      ) {
        ForEach(BotAvatarSet.allCases, id: \.self) { item in
          Text(verbatim: lookLabel(item.labelKey)).tag(item)
        }
      }
      .pickerStyle(.segmented)
      .padding(.horizontal, 16)
    }
  }

  private var outfitPicker: some View {
    VStack(spacing: 8) {
      sectionTitle(BotAvatarOutfit.groupLabelKey)
      if shown.drawnSet == .geo {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(BotAvatarOutfit.allCases, id: \.self) { item in
              outfitChip(item, selected: item == shown.drawnOutfit)
            }
          }
          .padding(.horizontal, 16)
        }
      } else {
        Text(verbatim: lookLabel("bot.avatar.noOutfit"))
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 20)
      }
    }
  }

  private func outfitChip(_ item: BotAvatarOutfit, selected: Bool) -> some View {
    Button {
      outfit = item.rawValue
    } label: {
      Text(verbatim: lookLabel(item.labelKey))
        .font(Typography.scaled(13, selected ? .semibold : .regular, relativeTo: .footnote))
        .foregroundStyle(selected ? Palette.primaryInk : Palette.ink2)
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(selected ? Palette.controlTint : Palette.card, in: Capsule())
        .overlay {
          Capsule().strokeBorder(selected ? Palette.control : Palette.line, lineWidth: selected ? 1.5 : 0.5)
        }
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var animalGrid: some View {
    let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: 4)
    let drawn = shown.drawnSet
    return LazyVGrid(columns: columns, spacing: 14) {
      ForEach(BotAvatarPreset.allPresets, id: \.rawValue) { item in
        let selected = item == preset
        Button {
          preset = item
        } label: {
          VStack(spacing: 5) {
            BotAvatarView(
              avatar: .preset(preset: item, palette: palette, set: set, outfit: outfit),
              size: 56,
              ground: Palette.app,
              quiet: true
            )
            .overlay {
              if selected {
                RoundedRectangle(cornerRadius: 56 * 0.265, style: .continuous)
                  .strokeBorder(Palette.control, lineWidth: 2.2)
              }
            }
            Text(verbatim: item.displayLabel(in: drawn))
              .font(Typography.scaled(11.5, selected ? .semibold : .regular, relativeTo: .caption2))
              .foregroundStyle(selected ? Palette.primaryInk : Palette.ink2)
              .lineLimit(1)
              .minimumScaleFactor(0.8)
          }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
    .padding(.horizontal, 16)
  }

  private var monogramEditor: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("1 or 2 letters")
        .font(Typography.scaled(13, .medium, relativeTo: .footnote))
        .foregroundStyle(Palette.ink2)
      TextField("DV", text: $monogramText)
        .textInputAutocapitalization(.characters)
        .autocorrectionDisabled()
        .font(Typography.scaled(20, .bold, relativeTo: .title3))
        .padding(12)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
        }
        .onChange(of: monogramText) { _, val in
          let trimmed = String(val.prefix(2))
          if trimmed != val { monogramText = trimmed }
        }
    }
    .padding(.horizontal, 20)
  }

  private var photoUploader: some View {
    VStack(spacing: 12) {
      Button {
        photoPickerPresented = true
      } label: {
        HStack(spacing: 8) {
          if uploading {
            DotMatrix(phase: .chase, size: 15, tint: Palette.primaryInk)
          } else {
            Image(icon: .image).font(Typography.icon(17))
          }
          Text(uploading ? "Uploading photo…" : "Choose photo from library")
            .font(Typography.scaled(15, .semibold, relativeTo: .callout))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 13)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
        }
      }
      .buttonStyle(.plain)
      .disabled(uploading)
      .padding(.horizontal, 20)
      .photosPicker(isPresented: $photoPickerPresented, selection: $selectedPhotoItem, matching: .images)

      let fallbackComputer = String(
        localized: "the Bot's computer", table: "Yuyu",
        bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
      Text("Photos are cropped to a square and stored on \(host?.displayName ?? fallbackComputer).")
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 24)
    }
  }

  private func uploadPhoto(_ item: PhotosPickerItem) {
    guard let host, let botId else { return }
    uploading = true
    Task {
      defer { uploading = false }
      do {
        guard let raw = try await item.loadTransferable(type: Data.self),
          let image = UIImage(data: raw)
        else { return }
        let jpeg = image.jpegData(compressionQuality: 0.85) ?? raw
        let updated = try await host.uploadBotAvatar(
          botId, mimeType: "image/jpeg", dataBase64: jpeg.base64EncodedString())
        uploadedAvatar = updated.avatar
      } catch {
        failure = host.words(for: error)
      }
    }
  }
}
