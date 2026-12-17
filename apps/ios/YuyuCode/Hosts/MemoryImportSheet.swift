import YuyuKit
import SwiftUI

/// Copies what the agents remember on their own into Kettu's memory: each agent's projects with
/// how many entries it remembers, ticked to import, then those about the user one by one, each
/// put in global memory only when ticked. Made anew with each opening, so nothing starts ticked
/// for global.
struct MemoryImportSheet: View {
  let host: HostModel
  let done: (MemoryImportResult) -> Void
  /// The sources unticked, by id.
  @State private var left: Set<String> = []
  /// The entries about the user ticked for global memory, by key.
  @State private var global: Set<String> = []
  @State private var busy = false
  @State private var failure: String?
  @Environment(\.dismiss) private var dismiss

  private var memory: HostMemory { HostMemory.of(host) }
  private var chosen: [MemoryImportSource] { (memory.scan?.sources ?? []).filter { !left.contains($0.id) } }

  private var projectStatus: MemoryLayerBackendStatus { memory.layerStatus(.project) }
  private var globalStatus: MemoryLayerBackendStatus { memory.layerStatus(.global) }

  private var projectBlockReason: String? { blockReason(for: projectStatus) }
  private var globalBlockReason: String? { blockReason(for: globalStatus) }

  private var hasAnyChosenEntry: Bool { !chosen.allSatisfy(\.entries.isEmpty) }

  private var chosenGlobalKeys: [String] {
    guard globalBlockReason == nil else { return [] }
    return chosen.flatMap { $0.entries.filter(\.aboutUser).map(\.key) }.filter(global.contains)
  }

  private var chosenProjectEntryCount: Int {
    let globalKeySet = Set(chosenGlobalKeys)
    return chosen.reduce(0) { sum, source in
      sum + source.entries.count { !globalKeySet.contains($0.key) }
    }
  }

  private var canImport: Bool {
    guard host.state.isConnected, hasAnyChosenEntry else { return false }
    if chosenProjectEntryCount > 0 && projectBlockReason != nil { return false }
    if !chosenGlobalKeys.isEmpty && globalBlockReason != nil { return false }
    return chosenProjectEntryCount > 0 || !chosenGlobalKeys.isEmpty
  }

  var body: some View {
    NavigationStack {
      Form { content }
        .deskForm()
        .navigationTitle(Text("Import agents\u{2019} memories"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", image: .close) { dismiss() }
          }
          ToolbarItem(placement: .confirmationAction) {
            if busy {
              DotMatrix(phase: .chase, size: 14, tint: Palette.ink2)
            } else {
              Button("Import", image: .check, action: run)
                .disabled(!canImport)
            }
          }
        }
        .failureAlert($failure, title: "Couldn't import")
    }
    .task { await memory.readScan() }
  }

  @ViewBuilder private var content: some View {
    if let scan = memory.scan {
      if scan.count == 0 {
        Section {
          Text("Nothing is left to import.").foregroundStyle(.secondary)
        }
      } else {
        targetProvidersSection(hasAboutYou: scan.sources.contains { $0.entries.contains(where: \.aboutUser) })

        let agents = scan.sources.reduce(into: [String]()) { if !$0.contains($1.agentId) { $0.append($1.agentId) } }
        ForEach(agents, id: \.self) { agentId in
          let sources = scan.sources.filter { $0.agentId == agentId }
          Section {
            ForEach(sources) { sourceRow($0) }
          } header: {
            Text("\(sources.first?.agentName ?? agentId), by project")
          } footer: {
            FormFootnoteMark {
              if agentId == agents.last {
                Text(
                  "Each goes into its project\u{2019}s memory on \(host.displayName), and the originals stay as they are."
                )
              }
            }
          }
        }
        let aboutYou = chosen.flatMap { $0.entries.filter(\.aboutUser) }
        if !aboutYou.isEmpty {
          Section {
            ForEach(aboutYou) { aboutRow($0) }
          } header: {
            Text("About you")
          } footer: {
            FormFootnoteMark {
              if let globalBlockReason {
                Text(verbatim: globalBlockReason)
                  .foregroundStyle(Palette.warning)
              } else {
                Text(
                  "Tick the ones to put in global memory, which every session uses. The rest go into their project\u{2019}s memory."
                )
              }
            }
          }
        }
      }
    } else if let error = memory.scanError {
      Section {
        HStack(spacing: 10) {
          Image(icon: .alertCircle).foregroundStyle(Palette.dangerStrong)
          Text("The agents\u{2019} memories could not be read: \(error)").frame(
            maxWidth: .infinity, alignment: .leading)
          Button("Try again") { Task { await memory.readScan() } }
            .buttonStyle(.secondary(.small))
            .fixedSize()
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
      }
    } else {
      Section { FormLoadingRow() }
    }
  }

  @ViewBuilder private func targetProvidersSection(hasAboutYou: Bool) -> some View {
    Section("Target providers") {
      targetProviderRow(layer: .project, status: projectStatus, blockReason: projectBlockReason)
      if hasAboutYou {
        targetProviderRow(layer: .global, status: globalStatus, blockReason: globalBlockReason)
      }
    }
  }

  private func targetProviderRow(
    layer: MemoryLayer, status: MemoryLayerBackendStatus, blockReason: String?
  ) -> some View {
    let providerName = memory.backendDisplayName(status.backendId)
    return VStack(alignment: .leading, spacing: 3) {
      LabeledContent {
        Text(verbatim: providerName)
          .foregroundStyle(blockReason == nil ? Palette.ink2 : Palette.warning)
      } label: {
        Text(verbatim: MemoryText.layerShortName(layer))
      }
      if let blockReason {
        Text(verbatim: blockReason)
          .font(Typography.facts)
          .foregroundStyle(Palette.warning)
      }
    }
    .padding(.vertical, 1)
  }

  private func blockReason(for status: MemoryLayerBackendStatus) -> String? {
    let provider = memory.backendDisplayName(status.backendId)
    if status.isDegraded {
      let state = MemoryText.stateLabel(status.state) ?? status.state
      return String(
        localized: "\(provider) is unavailable (\(state)). Finish configuring it or switch back to built-in.")
    }
    if !status.resolvedCapabilities.write {
      return String(localized: "\(provider) is read-only and cannot accept imported entries.")
    }
    return nil
  }

  private func sourceRow(_ source: MemoryImportSource) -> some View {
    let on = !left.contains(source.id)
    let blocked = projectBlockReason != nil && globalBlockReason != nil
    return Button {
      if on { left.insert(source.id) } else { left.remove(source.id) }
    } label: {
      HStack(spacing: 12) {
        Tick(on: on && !blocked)
        Label {
          Text(verbatim: source.projectName)
        } icon: {
          ProjectFolderMark(size: 17)
        }
        Spacer(minLength: 4)
        Text("^[\(source.entries.count) entry](inflect: true)").foregroundStyle(.secondary)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(busy || blocked)
    .opacity(blocked ? 0.5 : 1)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func aboutRow(_ entry: MemoryImportEntry) -> some View {
    let disabledGlobal = globalBlockReason != nil
    let on = !disabledGlobal && global.contains(entry.key)
    return Button {
      if on { global.remove(entry.key) } else { global.insert(entry.key) }
    } label: {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: entry.title)
          if !entry.description.isEmpty {
            Text(verbatim: entry.description).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
          }
        }
        Spacer(minLength: 4)
        VStack(spacing: 2) {
          Tick(on: on)
          Text("Global").font(.caption2).foregroundStyle(.secondary)
        }
        .accessibilityHidden(true)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(busy || disabledGlobal)
    .opacity(disabledGlobal ? 0.5 : 1)
    .accessibilityHint(Text("Put in global"))
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func run() {
    let sources = chosen
    let keys = chosenGlobalKeys
    busy = true
    Task {
      do {
        let result = try await memory.importMemory(sources, global: keys)
        done(result)
        dismiss()
      } catch {
        failure = MemoryText.failure(error)
        busy = false
      }
    }
  }
}

/// A round tick: filled in the tint when on.
private struct Tick: View {
  let on: Bool

  var body: some View {
    Image(icon: on ? .checkCircle : .circle)
      .font(.title3)
      .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
  }
}
