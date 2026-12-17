import YuyuKit
import SwiftUI

/// Settings › Memory on a computer: the switch, pluggable memory provider routing, an offer to
/// import what agents remember on their own while there is any, then global memory and one
/// project's, each with Add when writable. Search filters locally for built-in layers and queries
/// external providers with debounce and pagination.
struct HostMemoryPage: View {
  let host: HostModel
  @State private var query = ""
  @State private var adding: MemoryScope?
  @State private var importing = false
  /// What the import did, said once its sheet is gone.
  @State private var imported: MemoryImportResult?
  @State private var justImported: MemoryImportResult?
  /// The built-in layers listed whole after Show more.
  @State private var whole: Set<MemoryScope> = []
  /// The switch's new position while the host has not answered.
  @State private var wanted: Bool?
  @State private var savingProviders = false
  @State private var perLayerExpanded = false
  @State private var initializedPerLayer = false
  @State private var globalSearch = MemorySearchPage()
  @State private var projectSearch = MemorySearchPage()
  @State private var failure: String?
  @Environment(AppModel.self) private var app: AppModel?

  /// A built-in layer longer than this lists its latest `short` entries and a row that shows the rest.
  private static let long = 12
  private static let short = 10

  private var memory: HostMemory { HostMemory.of(host) }
  private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var connected: Bool { host.state.isConnected }

  private var searchTaskKey: String {
    let g = memory.layerStatus(.global)
    let p = memory.layerStatus(.project)
    return "\(needle)\n\(memory.project?.path ?? "")\n\(g.backendId):\(g.state)\n\(p.backendId):\(p.state)\n\(connected)"
  }

  var body: some View {
    Form {
      if let overview = memory.overview {
        switchSection(overview)
        if (wanted ?? overview.enabled), !overview.backends.isEmpty {
          MemoryProviderSection(
            host: host,
            overview: overview,
            busy: savingProviders,
            perLayerExpanded: $perLayerExpanded,
            onSelectDefault: selectDefaultProvider,
            onSelectOverride: selectLayerOverride
          )
        }
        searchSection
        if needle.isEmpty { list(overview) } else { results }
      } else {
        Section {
          MemoryStatusRow(host: host, error: memory.error) { Task { await memory.load() } }
        }
      }
    }
    .formPage(Text("Memory"), computer: host)
    .task { await memory.follow() }
    .task(id: memory.project?.path) {
      if let path = memory.project?.path { await memory.want(.project(path)) }
    }
    .task(id: searchTaskKey) {
      await runExternalSearch()
    }
    .onChange(of: memory.overview?.providers, initial: true) { _, next in
      guard !initializedPerLayer, let next else { return }
      initializedPerLayer = true
      if next.activeOverrideCount > 0 {
        perLayerExpanded = true
      }
    }
    .navigationDestination(item: $adding) { MemoryEntryPage(host: host, scope: $0, id: nil) }
    .sheet(isPresented: $importing) {
      imported = justImported
      justImported = nil
    } content: {
      MemoryImportSheet(host: host) { justImported = $0 }
    }
    .failureAlert($failure)
    .alert(
      importedTitle, isPresented: Binding(get: { imported != nil }, set: { if !$0 { imported = nil } })
    ) {
      Button("OK", role: .cancel) {}
    }
  }

  // MARK: Switch & search

  private func switchSection(_ overview: MemoryOverview) -> some View {
    let on = wanted ?? overview.enabled
    return Section {
      Toggle(isOn: Binding(get: { on }, set: { setEnabled($0) })) {
        VStack(alignment: .leading, spacing: 1) {
          Text("Use memory")
          Group {
            if on {
              Text(
                "Every agent gets it when a session starts. Harnesses\u{2019} own memory is off in Kettu\u{2019}s sessions."
              )
            } else {
              Text("Off: each agent goes back to its own memory, as its harness keeps it.")
            }
          }
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
        }
      }
      .disabled(!connected || wanted != nil)

      if on, overview.backends.isEmpty {
        NavigationLink {
          MarketplaceView(hostId: host.id, tab: .plugins)
        } label: {
          VStack(alignment: .leading, spacing: 2) {
            Text("Memory provider")
              .foregroundStyle(Palette.ink)
            Text("Using Kettu built-in (Markdown)")
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
            Text("Browse memory plugins")
              .font(Typography.scaled(13.5, .medium, relativeTo: .footnote))
              .foregroundStyle(Palette.primaryInk)
              .padding(.top, 2)
          }
          .padding(.vertical, 2)
        }
      }
    }
  }

  private var searchSection: some View {
    let semantic = memory.hasActiveSemanticSearch
    return Section {
      VStack(alignment: .leading, spacing: 6) {
        SearchField(
          prompt: semantic ? Text("Search memory semantically\u{2026}") : Text("Search memory"),
          text: $query,
          raised: true
        )
        if semantic {
          KindTag(Text("Semantic"), icon: .sparkles)
            .padding(.leading, 4)
        }
      }
      .formBareRow()
    }
  }

  // MARK: The list

  @ViewBuilder private func list(_ overview: MemoryOverview) -> some View {
    if overview.importable > 0 {
      Section {
        TwoLineLabel(
          title: found(overview),
          note: Text(
            "Copy them into Kettu\u{2019}s memory so every agent can use them. The originals stay as they are."),
          icon: .download)
        Button("Import\u{2026}") { importing = true }.disabled(!connected)
      }
    }
    globalSection
    projectSection(overview)
  }

  private var globalSection: some View {
    let status = memory.layerStatus(.global)
    let entries = memory.entries(.global)
    let displayCount: Int? =
      status.isDegraded ? nil : (memory.totalCount(.global) ?? entries?.count)
    return Section {
      if status.isDegraded {
        MemoryDegradedCard(host: host, layer: .global, status: status)
      } else if let entries {
        if entries.isEmpty {
          EmptyLayerRow(
            title: Text("Nothing in global memory yet"),
            hint: Text(
              "Agents note what they learn about you as they work, and ask you before keeping it. You can add things yourself too."
            ))
        } else {
          rows(.global, entries, isExternal: status.isExternal)
        }
      } else {
        MemoryStatusRow(host: host, error: memory.layerError(.global)) {
          Task { await memory.readLayer(.global) }
        }
      }
    } header: {
      heading(
        Text("Global"),
        count: displayCount,
        status: status,
        add: memory.canWrite(.global) ? .global : nil
      )
    } footer: {
      if status.isExternal {
        let providerName = memory.backendDisplayName(status.backendId)
        FormFootnoteMark {
          Text("Managed by \(providerName). This layer is excluded from Kettu E2EE Cloud Sync.")
        }
      }
    }
  }

  @ViewBuilder private func projectSection(_ overview: MemoryOverview) -> some View {
    let status = memory.layerStatus(.project)
    if let project = memory.project {
      let scope = MemoryScope.project(project.path)
      let entries = memory.entries(scope)
      let displayCount: Int? = {
        if status.isDegraded { return nil }
        if let total = memory.totalCount(scope) { return total }
        if let entries { return entries.count }
        if project.countUnknown == true { return nil }
        return project.count
      }()
      Section {
        if status.isDegraded {
          MemoryDegradedCard(host: host, layer: .project, status: status)
        } else if let entries {
          if entries.isEmpty {
            EmptyLayerRow(
              title: Text("Nothing remembered for \(project.name) yet"),
              hint: Text(
                "Agents note how to run it, its pitfalls and decisions as they work. You can add things yourself too."))
          } else {
            rows(scope, entries, isExternal: status.isExternal)
          }
        } else {
          MemoryStatusRow(host: host, error: memory.layerError(scope)) { Task { await memory.readLayer(scope) } }
        }
      } header: {
        heading(
          Text("Project"),
          count: displayCount,
          status: status,
          add: memory.canWrite(.project) ? scope : nil
        ) {
          Menu {
            ForEach(overview.projects) { item in
              Button(item.name) { memory.chosenProject = item.path }
            }
          } label: {
            HStack(spacing: 4) {
              ProjectIconMark(
                icon: host.projectIcon(project.path),
                size: 14,
                fallback: .folder(),
                defaultIconTint: Palette.iconInk,
                dynamicType: false
              )
              Text(verbatim: project.name).lineLimit(1)
              Image(icon: .chevronDown).font(Typography.icon(11, .semibold))
            }
            .font(Typography.scaled(13.5, .medium, relativeTo: .footnote))
            .foregroundStyle(Palette.ink2)
          }
          .textCase(nil)
        }
      } footer: {
        FormFootnoteMark {
          if status.isExternal {
            let providerName = memory.backendDisplayName(status.backendId)
            Text("Managed by \(providerName). This layer is excluded from Kettu E2EE Cloud Sync.")
          } else {
            Text("Kept on \(host.displayName). Cloud sync carries it to your other computers, end-to-end encrypted.")
          }
        }
      }
    } else {
      Section {
        if status.isDegraded {
          MemoryDegradedCard(host: host, layer: .project, status: status)
        } else {
          EmptyLayerRow(
            title: Text("No projects yet"),
            hint: Text("Once you open a project, agents note what they learn about it as they work."))
        }
      } header: {
        heading(Text("Project"), count: nil, status: status, add: nil)
      } footer: {
        if status.isExternal {
          let providerName = memory.backendDisplayName(status.backendId)
          FormFootnoteMark {
            Text("Managed by \(providerName). This layer is excluded from Kettu E2EE Cloud Sync.")
          }
        }
      }
    }
  }

  @ViewBuilder private func rows(_ scope: MemoryScope, _ entries: [MemoryEntry], isExternal: Bool) -> some View {
    if isExternal || memory.hasMore(scope) {
      ForEach(entries) { MemoryRow(host: host, scope: scope, entry: $0) }
      if memory.hasMore(scope) {
        loadMoreButton(loading: memory.isLoadingMore(scope)) {
          Task { await memory.loadMore(scope) }
        }
      }
    } else {
      let cut = !whole.contains(scope) && entries.count > Self.long
      ForEach(cut ? Array(entries.prefix(Self.short)) : entries) { MemoryRow(host: host, scope: scope, entry: $0) }
      if cut {
        Button("Show \(entries.count - Self.short) more") {
          withAnimation(.snappy) { _ = whole.insert(scope) }
        }
        .frame(maxWidth: .infinity)
      }
    }
  }

  private func loadMoreButton(loading: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 8) {
        if loading {
          DotMatrix(phase: .chase, size: 13, tint: Palette.ink3)
        }
        Text("Load more")
      }
      .frame(maxWidth: .infinity)
    }
    .disabled(!connected || loading)
  }

  /// A layer's title with its count, optional Add at the right, and clickable external provider pill.
  private func heading(
    _ title: Text, count: Int?, status: MemoryLayerBackendStatus, add scope: MemoryScope?
  ) -> some View {
    heading(title, count: count, status: status, add: scope) { EmptyView() }
  }

  private func heading(
    _ title: Text, count: Int?, status: MemoryLayerBackendStatus, add scope: MemoryScope?,
    @ViewBuilder middle: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 10) {
        if let count, count > 0 { CountedHeader(title: title, count: count) } else { title }
        Spacer()
        middle()
        if let scope {
          Button {
            adding = scope
          } label: {
            Label("Add", image: .plus).font(Typography.scaled(13.5, .medium, relativeTo: .footnote))
              .labelStyle(TintedLabelStyle())
          }
          .textCase(nil)
          .disabled(!connected)
        }
      }
      if status.isExternal {
        MemoryProviderSourcePill(
          host: host,
          backendId: status.backendId,
          name: memory.backendDisplayName(status.backendId),
          state: status.state
        )
      }
    }
  }

  private func found(_ overview: MemoryOverview) -> Text {
    guard let scan = memory.scan, scan.count > 0 else {
      return Text("Found ^[\(overview.importable) memory](inflect: true) in the agents\u{2019} own memory")
    }
    let agents = Set(scan.sources.map(\.agentId))
    if agents.count == 1, let name = scan.sources.first?.agentName {
      return Text("Found ^[\(scan.count) memory](inflect: true) in \(name)")
    }
    return Text("Found ^[\(scan.count) memory](inflect: true) in ^[\(agents.count) agent](inflect: true)")
  }

  // MARK: Search

  /// What matches, grouped by layer; a layer without a match is left out. Built-in layers filter
  /// locally; external layers use debounced `memory.query` with pagination.
  @ViewBuilder private var results: some View {
    let globalStatus = memory.layerStatus(.global)
    let projectStatus = memory.layerStatus(.project)
    let project = memory.project

    let globalItems: [MemoryEntry] = {
      if globalStatus.isDegraded { return [] }
      if globalStatus.isExternal { return globalSearch.items }
      return (memory.entries(.global) ?? []).filter(matches)
    }()

    let localItems: [MemoryEntry] = {
      guard let project, !projectStatus.isDegraded else { return [] }
      if projectStatus.isExternal { return projectSearch.items }
      return (memory.entries(.project(project.path)) ?? []).filter(matches)
    }()

    let anyLoading =
      (globalStatus.isExternal && globalStatus.isReady && globalSearch.loading)
      || (project != nil && projectStatus.isExternal && projectStatus.isReady && projectSearch.loading)
    let anyError = globalSearch.error != nil || projectSearch.error != nil

    if anyLoading && globalItems.isEmpty && localItems.isEmpty {
      Section { FormLoadingRow() }
    } else if !anyLoading && !anyError && globalItems.isEmpty && localItems.isEmpty {
      ContentUnavailableView("No memory matches \u{201C}\(needle)\u{201D}", image: .search)
        .formBareRow()
    }

    if globalStatus.isExternal && globalStatus.isReady, let error = globalSearch.error {
      Section {
        MemoryStatusRow(host: host, error: error) {
          Task { await runExternalSearch(immediate: true) }
        }
      } header: {
        Text("Global")
      }
    } else if !globalItems.isEmpty {
      Section {
        ForEach(globalItems) { MemoryRow(host: host, scope: .global, entry: $0) }
        if globalStatus.isExternal && globalSearch.hasMore {
          loadMoreButton(loading: globalSearch.loadingMore) {
            Task { await loadMoreExternalSearch(for: .global) }
          }
        }
      } header: {
        HStack(spacing: 8) {
          CountedHeader(title: Text("Global"), count: globalSearch.total ?? globalItems.count)
          if globalStatus.isExternal && globalSearch.mode == "semantic" {
            KindTag(Text("Semantic"), icon: .sparkles).textCase(nil)
          }
        }
      }
    }

    if let project {
      let scope = MemoryScope.project(project.path)
      if projectStatus.isExternal && projectStatus.isReady, let error = projectSearch.error {
        Section {
          MemoryStatusRow(host: host, error: error) {
            Task { await runExternalSearch(immediate: true) }
          }
        } header: {
          Text(verbatim: project.name)
        }
      } else if !localItems.isEmpty {
        Section {
          ForEach(localItems) { MemoryRow(host: host, scope: scope, entry: $0) }
          if projectStatus.isExternal && projectSearch.hasMore {
            loadMoreButton(loading: projectSearch.loadingMore) {
              Task { await loadMoreExternalSearch(for: scope) }
            }
          }
        } header: {
          HStack(spacing: 8) {
            CountedHeader(title: Text(verbatim: project.name), count: projectSearch.total ?? localItems.count)
            if projectStatus.isExternal && projectSearch.mode == "semantic" {
              KindTag(Text("Semantic"), icon: .sparkles).textCase(nil)
            }
          }
        }
      }
    }
  }

  private func matches(_ entry: MemoryEntry) -> Bool {
    "\(entry.title)\n\(entry.description)\n\(entry.body)".localizedStandardContains(needle)
  }

  private func runExternalSearch(immediate: Bool = false) async {
    let q = needle
    guard !q.isEmpty, connected else {
      globalSearch = MemorySearchPage()
      projectSearch = MemorySearchPage()
      return
    }
    let searchGlobal = memory.layerStatus(.global).isExternal && memory.layerStatus(.global).isReady
    let projectPath = memory.project?.path
    let searchProject = projectPath != nil && memory.layerStatus(.project).isExternal && memory.layerStatus(.project).isReady
    guard searchGlobal || searchProject else {
      globalSearch = MemorySearchPage()
      projectSearch = MemorySearchPage()
      return
    }
    if searchGlobal { globalSearch.loading = true; globalSearch.error = nil } else { globalSearch = MemorySearchPage() }
    if searchProject { projectSearch.loading = true; projectSearch.error = nil } else { projectSearch = MemorySearchPage() }

    if !immediate {
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
    }

    if searchGlobal {
      do {
        let page = try await memory.query(.global, query: q, offset: 0, limit: HostMemory.pageSize)
        guard !Task.isCancelled else { return }
        globalSearch = MemorySearchPage(
          items: page.items, hasMore: page.hasMore, total: page.total, mode: page.mode, loading: false)
      } catch {
        guard !Task.isCancelled else { return }
        globalSearch = MemorySearchPage(loading: false, error: MemoryText.failure(error))
      }
    }

    if let projectPath, searchProject {
      do {
        let page = try await memory.query(.project(projectPath), query: q, offset: 0, limit: HostMemory.pageSize)
        guard !Task.isCancelled else { return }
        projectSearch = MemorySearchPage(
          items: page.items, hasMore: page.hasMore, total: page.total, mode: page.mode, loading: false)
      } catch {
        guard !Task.isCancelled else { return }
        projectSearch = MemorySearchPage(loading: false, error: MemoryText.failure(error))
      }
    }
  }

  private func loadMoreExternalSearch(for scope: MemoryScope) async {
    let q = needle
    guard !q.isEmpty, connected else { return }
    switch scope {
    case .global:
      guard globalSearch.hasMore, !globalSearch.loadingMore else { return }
      globalSearch.loadingMore = true
      do {
        let page = try await memory.query(
          .global, query: q, offset: globalSearch.items.count, limit: HostMemory.pageSize)
        let seen = Set(globalSearch.items.map(\.id))
        globalSearch.items.append(contentsOf: page.items.filter { !seen.contains($0.id) })
        globalSearch.hasMore = page.hasMore
        globalSearch.total = page.total ?? globalSearch.total
        globalSearch.mode = page.mode ?? globalSearch.mode
        globalSearch.loadingMore = false
      } catch {
        globalSearch.loadingMore = false
        failure = MemoryText.failure(error)
      }
    case .project:
      guard projectSearch.hasMore, !projectSearch.loadingMore else { return }
      projectSearch.loadingMore = true
      do {
        let page = try await memory.query(
          scope, query: q, offset: projectSearch.items.count, limit: HostMemory.pageSize)
        let seen = Set(projectSearch.items.map(\.id))
        projectSearch.items.append(contentsOf: page.items.filter { !seen.contains($0.id) })
        projectSearch.hasMore = page.hasMore
        projectSearch.total = page.total ?? projectSearch.total
        projectSearch.mode = page.mode ?? projectSearch.mode
        projectSearch.loadingMore = false
      } catch {
        projectSearch.loadingMore = false
        failure = MemoryText.failure(error)
      }
    case .bot:
      break
    }
  }

  // MARK: Changes

  private func setEnabled(_ on: Bool) {
    wanted = on
    Task {
      do { try await memory.setEnabled(on) } catch { failure = MemoryText.failure(error) }
      wanted = nil
    }
  }

  private func selectDefaultProvider(_ selected: String) {
    let result = memory.providers.selectingDefault(selected, backends: memory.availableBackends)
    savingProviders = true
    Task {
      defer { savingProviders = false }
      do {
        _ = try await memory.setProviders(result.next)
        if let routed = result.routedPartial {
          withAnimation(.snappy) { perLayerExpanded = true }
          let layers = MemoryText.formattedLayers(routed.layers)
          let defaultName = memory.backendDisplayName(result.next.defaultBackend)
          app?.toast = Toast(
            message: String(
              localized:
                "\(routed.backend.name) only supports \(layers) — applied as a per-layer override; other layers stay on \(defaultName)."
            ),
            action: String(localized: "OK"),
            seconds: 4
          ) {}
        }
      } catch {
        failure = MemoryText.failure(error)
      }
    }
  }

  private func selectLayerOverride(_ layer: MemoryLayer, backendId: String?) {
    let next = memory.providers.settingOverride(layer: layer, backendId: backendId)
    savingProviders = true
    Task {
      defer { savingProviders = false }
      do {
        _ = try await memory.setProviders(next)
      } catch {
        failure = MemoryText.failure(error)
      }
    }
  }

  /// An alert's title shows inflection markup as typed, so the text is inflected first.
  private var importedTitle: Text {
    guard let imported else { return Text(verbatim: "") }
    let title =
      imported.skipped > 0
      ? AttributedString(
        localized:
          "Imported ^[\(imported.imported) memory](inflect: true) and skipped \(imported.skipped) already in Kettu\u{2019}s memory"
      )
      : AttributedString(localized: "Imported ^[\(imported.imported) memory](inflect: true)")
    return Text(verbatim: String(title.characters))
  }
}

// MARK: Provider Switcher Section

/// Provider switcher & collapsible per-layer routing shown when at least one `memoryBackend` plugin is installed.
private struct MemoryProviderSection: View {
  let host: HostModel
  let overview: MemoryOverview
  let busy: Bool
  @Binding var perLayerExpanded: Bool
  let onSelectDefault: (String) -> Void
  let onSelectOverride: (MemoryLayer, String?) -> Void

  private var memory: HostMemory { HostMemory.of(host) }
  private var connected: Bool { host.state.isConnected }
  private var config: MemoryProvidersConfig { overview.resolvedProviders }
  private var backends: [PluginMemoryBackendInfo] { overview.backends }

  private var defaultName: String {
    memory.backendDisplayName(config.defaultBackend)
  }

  private var defaultPluginId: String? {
    memory.pluginId(for: config.defaultBackend)
  }

  var body: some View {
    Section {
      LabeledContent {
        Menu {
          Picker(
            String(localized: "Default provider"),
            selection: Binding(get: { config.defaultBackend }, set: { onSelectDefault($0) })
          ) {
            Text("Kettu built-in (Markdown)").tag(MemoryProvidersConfig.builtinBackendId)
            ForEach(backends) { backend in
              Text(verbatim: optionTitle(for: backend, includeLayers: true)).tag(backend.id)
            }
            if config.defaultBackend != MemoryProvidersConfig.builtinBackendId,
              !backends.contains(where: { $0.id == config.defaultBackend })
            {
              Text(verbatim: "\(defaultName) · \(String(localized: "Not installed"))")
                .tag(config.defaultBackend)
            }
          }
        } label: {
          MenuValue(text: Text(verbatim: defaultName))
        }
        .disabled(!connected || busy)
      } label: {
        VStack(alignment: .leading, spacing: 1) {
          Text("Default provider")
          Text("Used across memory layers unless overridden below.")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
        }
      }

      if let defaultPluginId, backends.contains(where: { $0.pluginId == defaultPluginId }) {
        NavigationLink {
          PluginRouteView(host: host, pluginId: defaultPluginId)
        } label: {
          Label("Configure plugin", image: .settings)
            .foregroundStyle(Palette.primaryInk)
        }
      }

      NavigationLink {
        MarketplaceView(hostId: host.id, tab: .plugins)
      } label: {
        Label("More plugins", image: .puzzle)
          .foregroundStyle(Palette.ink)
      }

      DisclosureGroup(isExpanded: $perLayerExpanded) {
        ForEach(MemoryLayer.allCases) { layer in
          MemoryLayerOverrideRow(
            host: host,
            layer: layer,
            config: config,
            backends: backends,
            status: overview.layerStatus(layer),
            disabled: !connected || busy,
            onSelect: { onSelectOverride(layer, $0) }
          )
        }
      } label: {
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 1) {
            Text("Per-layer provider")
            Text("Route global, project, and Bot memory independently.")
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 4)
          let count = config.activeOverrideCount
          if count > 0 {
            Pill(Text("^[\(count) override](inflect: true)"), tone: .neutral, outline: true)
          }
        }
      }
    } header: {
      Text("Memory provider")
    }
  }

  private func optionTitle(for backend: PluginMemoryBackendInfo, includeLayers: Bool) -> String {
    var parts = [backend.name]
    if let state = MemoryText.stateLabel(backend.state) {
      parts.append(state)
    }
    if includeLayers, backend.layers.count < MemoryLayer.allCases.count {
      let layers = MemoryText.formattedLayers(backend.layers)
      parts.append(String(localized: "Supports \(layers)"))
    }
    return parts.joined(separator: " · ")
  }
}

private struct MemoryLayerOverrideRow: View {
  let host: HostModel
  let layer: MemoryLayer
  let config: MemoryProvidersConfig
  let backends: [PluginMemoryBackendInfo]
  let status: MemoryLayerBackendStatus
  let disabled: Bool
  let onSelect: (String?) -> Void

  private static let inheritSentinel = "__inherit__"
  private var memory: HostMemory { HostMemory.of(host) }

  private var overrideValue: String? { config.layerOverrides?[layer] }
  private var selection: String { overrideValue ?? Self.inheritSentinel }

  private var supportedBackends: [PluginMemoryBackendInfo] {
    backends.filter { $0.layers.contains(layer) }
  }

  private var defaultDisplayName: String {
    memory.backendDisplayName(config.defaultBackend)
  }

  private var currentLabel: String {
    if let overrideValue {
      return memory.backendDisplayName(overrideValue)
    }
    return String(localized: "Follow default (\(defaultDisplayName))")
  }

  private var layerHint: LocalizedStringKey {
    switch layer {
    case .global: "Facts and preferences shared across every session."
    case .project: "Repository conventions, pitfalls, and architecture notes."
    case .bot: "Long-term memory scoped to each Bot across its chats."
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      LabeledContent {
        Menu {
          Picker(
            MemoryText.layerShortName(layer),
            selection: Binding(
              get: { selection },
              set: { next in onSelect(next == Self.inheritSentinel ? nil : next) }
            )
          ) {
            Text("Follow default (\(defaultDisplayName))").tag(Self.inheritSentinel)
            Text("Kettu built-in (Markdown)").tag(MemoryProvidersConfig.builtinBackendId)
            ForEach(supportedBackends) { backend in
              let suffix = MemoryText.stateLabel(backend.state).map { " · \($0)" } ?? ""
              Text(verbatim: "\(backend.name)\(suffix)").tag(backend.id)
            }
            if let overrideValue,
              overrideValue != MemoryProvidersConfig.builtinBackendId,
              !supportedBackends.contains(where: { $0.id == overrideValue })
            {
              Text(verbatim: "\(memory.backendDisplayName(overrideValue)) · \(String(localized: "Not installed"))")
                .tag(overrideValue)
            }
          }
        } label: {
          MenuValue(text: Text(verbatim: currentLabel))
        }
        .disabled(disabled)
      } label: {
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: MemoryText.layerShortName(layer))
          Text(layerHint)
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
        }
      }

      if status.isExternal {
        let providerName = memory.backendDisplayName(status.backendId)
        Text("Managed by \(providerName); excluded from Kettu E2EE Cloud Sync.")
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
      }
    }
    .padding(.vertical, 2)
  }
}

/// An entry's row: its title, then who wrote it last and when, the summary under them; the row
/// opens the entry's page.
struct MemoryRow: View {
  let host: HostModel
  let scope: MemoryScope
  let entry: MemoryEntry

  var body: some View {
    NavigationLink {
      MemoryEntryPage(host: host, scope: scope, id: entry.id)
    } label: {
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(verbatim: entry.title).font(Typography.scaled(15.5, .medium, relativeTo: .callout)).lineLimit(1)
          if entry.isReadOnly {
            Image(icon: .lock)
              .font(Typography.icon(11))
              .foregroundStyle(Palette.faint)
              .accessibilityLabel("Read-only")
          }
          Spacer(minLength: 4)
          let when = RelativeTime.short(entry.updatedAt)
          HStack(spacing: 4) {
            MemoryWriterMark(agentId: entry.source.agentId)
            Text(verbatim: when).font(Typography.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
              .monospacedDigit()
          }
          .fixedSize()
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: "\(MemoryText.writer(entry, on: host)) · \(when)"))
        }
        if !entry.description.isEmpty {
          Text(verbatim: entry.description).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
        }
      }
      // `.mem`: 10 points of padding and the kit's line heights, 20 and 18.
      .padding(.vertical, 2)
    }
    .navigationLinkIndicatorVisibility(.hidden)
  }
}

/// A layer with nothing in it yet: what fills it, and that the user can add to it.
private struct EmptyLayerRow: View {
  let title: Text
  let hint: Text

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      title
      hint.font(Typography.facts).foregroundStyle(Palette.ink3)
    }
    .padding(.vertical, 2)
  }
}

/// A row that stands in while memory is read, or says why it could not be, with Try again.
struct MemoryStatusRow: View {
  let host: HostModel
  let error: String?
  let retry: () -> Void

  var body: some View {
    HStack(spacing: 10) {
      if !host.state.isConnected {
        Image(icon: .unavailable).foregroundStyle(.tertiary)
        Text("Opens once \(host.displayName) is online.")
      } else if let error {
        Image(icon: .alertCircle).foregroundStyle(Palette.dangerStrong)
        Text("Memory could not be read: \(error)").frame(maxWidth: .infinity, alignment: .leading)
        Button("Try again", action: retry)
          .buttonStyle(.secondary(.small))
          .fixedSize()
      } else {
        DotMatrix(phase: .chase, size: 14, tint: Palette.ink3)
        Text("Reading from \(host.displayName)\u{2026}")
      }
    }
    .font(.subheadline)
    .foregroundStyle(.secondary)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
