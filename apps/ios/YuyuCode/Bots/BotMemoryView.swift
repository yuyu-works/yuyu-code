import YuyuKit
import SwiftUI
import UIKit

/// Bot panel · Memory detail view:
/// - Lightweight clickable external provider source pill when Bot memory routes to a plugin;
/// - Non-silent degraded guide card when the backing provider needs setup, is disabled, missing, or errored;
/// - Search prompt `"Search <Bot>’s memory"` (with semantic search query/badge for external providers);
/// - `"Waiting for your OK N"` proposals with `Remember` / `Don’t`;
/// - `"Remembered N"` entries with capability/`readOnly` pruning and `Load more` pagination;
/// - Footer `"Shared by every chat · Project › <Bot> › Global"`.
struct BotMemoryView: View {
  let host: HostModel
  let bot: BotView
  @Binding var addingMemory: Bool

  @State private var query = ""
  @State private var externalSearch = MemorySearchPage()
  @State private var editingEntryId: String?
  @State private var pendingDelete: MemoryEntry?
  @State private var busyProposalId: String?
  @State private var failure: String?
  @Environment(AppModel.self) private var app: AppModel?

  private var memory: HostMemory { HostMemory.of(host) }
  private var scope: MemoryScope { .bot(bot.id) }
  private var online: Bool { host.state.isConnected }
  private var botStatus: MemoryLayerBackendStatus { memory.layerStatus(.bot) }
  private var canWrite: Bool { memory.canWrite(.bot) }
  private var semanticSearch: Bool { memory.hasSemanticSearch(for: .bot) }

  private var proposals: [BotMemoryProposal] {
    host.botMemoryProposals[bot.id] ?? []
  }

  private var trimmedQuery: String {
    query.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var rawEntries: [MemoryEntry]? {
    memory.entries(scope)
  }

  private var entries: [MemoryEntry] {
    if botStatus.isExternal && !trimmedQuery.isEmpty {
      return externalSearch.items
    }
    let raw = rawEntries ?? []
    let needle = trimmedQuery
    guard !needle.isEmpty else { return raw }
    return raw.filter {
      "\($0.title)\n\($0.description)\n\($0.body)".localizedStandardContains(needle)
    }
  }

  private var isCompletelyEmpty: Bool {
    guard !botStatus.isDegraded, let raw = rawEntries else { return false }
    return raw.isEmpty && proposals.isEmpty && trimmedQuery.isEmpty && memory.layerError(scope) == nil
  }

  private var searchTaskKey: String {
    "\(trimmedQuery)\n\(botStatus.backendId):\(botStatus.state)\n\(online)\n\(bot.id)"
  }

  var body: some View {
    Form {
      if botStatus.isExternal {
        externalSourceSection
      }

      if botStatus.isDegraded {
        Section {
          MemoryDegradedCard(host: host, layer: .bot, status: botStatus)
        }
        proposalsSection
        manageSettingsSection
      } else if isCompletelyEmpty {
        Section {
          BotDetailEmptyStage(
            icon: .brain,
            title: Text("No memories yet"),
            description: Text("Notes you save here are shared by every chat with \(bot.name)."),
            footnote: Text("Shared by every chat · Project › \(bot.name) › Global")
          ) {
            if canWrite {
              Button {
                addingMemory = true
              } label: {
                Label("Add memory", image: .plus)
              }
              .buttonStyle(.primary(.regular, pill: true))
              .disabled(!online)
            }
          }
          .formBareRow()
        }
        if botStatus.isExternal {
          manageSettingsSection
        }
      } else {
        if !(rawEntries ?? []).isEmpty || !trimmedQuery.isEmpty {
          Section {
            VStack(alignment: .leading, spacing: 6) {
              SearchField(
                prompt: semanticSearch
                  ? Text("Search \(bot.name)\u{2019}s memory semantically\u{2026}")
                  : Text("Search \(bot.name)\u{2019}s memory"),
                text: $query,
                raised: true
              )
              if semanticSearch {
                KindTag(Text("Semantic"), icon: .sparkles)
                  .padding(.leading, 4)
              }
            }
            .formBareRow()
          }
        }

        proposalsSection

        // Bot's remembered entries.
        Section {
          if botStatus.isExternal && !trimmedQuery.isEmpty {
            externalSearchBody
          } else if rawEntries == nil {
            MemoryStatusRow(host: host, error: memory.layerError(scope)) {
              Task { await memory.readLayer(scope) }
            }
          } else {
            if let error = memory.layerError(scope) {
              MemoryStatusRow(host: host, error: error) {
                Task { await memory.readLayer(scope) }
              }
            }
            if entries.isEmpty {
              emptyListState
            } else {
              ForEach(entries) { entry in
                entryRow(entry)
              }
              if trimmedQuery.isEmpty && memory.hasMore(scope) {
                loadMoreButton(loading: memory.isLoadingMore(scope)) {
                  Task { await memory.loadMore(scope) }
                }
              }
            }
          }
        } header: {
          HStack(spacing: 8) {
            let count =
              (botStatus.isExternal && !trimmedQuery.isEmpty)
              ? (externalSearch.total ?? entries.count)
              : (trimmedQuery.isEmpty ? (memory.totalCount(scope) ?? entries.count) : entries.count)
            if count > 0 {
              CountedHeader(title: Text("Remembered"), count: count)
            } else {
              Text("Remembered")
            }
            if botStatus.isExternal && !trimmedQuery.isEmpty && externalSearch.mode == "semantic" {
              KindTag(Text("Semantic"), icon: .sparkles).textCase(nil)
            }
          }
        } footer: {
          if botStatus.isExternal {
            let providerName = memory.backendDisplayName(botStatus.backendId)
            Text(
              "Shared by every chat · Project › \(bot.name) › Global\nManaged by \(providerName); excluded from Kettu E2EE Cloud Sync."
            )
          } else {
            Text("Shared by every chat · Project › \(bot.name) › Global")
          }
        }

        manageSettingsSection
      }
    }
    .deskForm()
    .navigationDestination(item: $editingEntryId) { entryId in
      MemoryEntryPage(host: host, scope: scope, id: entryId, startEditing: true)
    }
    .sheet(isPresented: $addingMemory) {
      NavigationStack {
        MemoryEntryPage(host: host, scope: scope, id: nil)
      }
    }
    .alert(
      pendingDelete.map { String(localized: "Delete \u{201C}\($0.title)\u{201D}?") } ?? "",
      isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
      presenting: pendingDelete
    ) { entry in
      Button("Delete", role: .destructive) { remove(entry) }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("It is removed from \(bot.name)\u{2019}s memory, and won\u{2019}t be used in future chats.")
    }
    .task {
      await memory.follow()
    }
    .task(id: "\(host.id)/\(bot.id)/\(online)") {
      guard online else { return }
      await memory.want(scope)
      await host.refreshBotMemoryProposals(bot.id)
    }
    .task(id: searchTaskKey) {
      await runExternalSearch()
    }
    .refreshable {
      await memory.readLayer(scope)
      await host.refreshBotMemoryProposals(bot.id)
    }
    .failureAlert($failure)
  }

  // MARK: Subsections

  private var externalSourceSection: some View {
    Section {
      HStack(spacing: 8) {
        MemoryProviderSourcePill(
          host: host,
          backendId: botStatus.backendId,
          name: memory.backendDisplayName(botStatus.backendId),
          state: botStatus.state,
          fallbackToMemorySettings: true
        )
        Spacer(minLength: 4)
        NavigationLink {
          HostMemoryPage(host: host)
        } label: {
          Text("Settings")
            .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
        }
        .buttonStyle(.plain)
      }
      .formBareRow()
    }
  }

  @ViewBuilder private var proposalsSection: some View {
    if !proposals.isEmpty {
      Section {
        ForEach(proposals) { proposal in
          VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: proposal.title)
              .font(Typography.scaled(15, .semibold, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
            if !proposal.description.isEmpty {
              Text(verbatim: proposal.description)
                .font(Typography.scaled(13, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
            }
            HStack(spacing: 8) {
              Button("Remember") {
                answer(proposal, remember: true)
              }
              .buttonStyle(.primary(.regular, fill: true))
              .disabled(!online || busyProposalId == proposal.id)

              Button("Don’t") {
                answer(proposal, remember: false)
              }
              .buttonStyle(.quiet(.regular, fill: true))
              .disabled(!online || busyProposalId == proposal.id)
            }
            .padding(.top, 4)
          }
          .padding(.vertical, 3)
        }
      } header: {
        HStack(spacing: 6) {
          Circle().fill(Palette.attDot).frame(width: 6.5, height: 6.5)
          CountedHeader(title: Text("Waiting for your OK"), count: proposals.count)
            .foregroundStyle(Palette.att)
        }
      } footer: {
        Text(
          "Proposed by external channel or group chats. Nothing enters \(bot.name)\u{2019}s memory until you approve."
        )
      }
    }
  }

  @ViewBuilder private var externalSearchBody: some View {
    if externalSearch.loading && externalSearch.items.isEmpty {
      FormLoadingRow()
    } else if let error = externalSearch.error {
      MemoryStatusRow(host: host, error: error) {
        Task { await runExternalSearch(immediate: true) }
      }
    } else if externalSearch.items.isEmpty {
      emptyListState
    } else {
      ForEach(externalSearch.items) { entry in
        entryRow(entry)
      }
      if externalSearch.hasMore {
        loadMoreButton(loading: externalSearch.loadingMore) {
          Task { await loadMoreExternalSearch() }
        }
      }
    }
  }

  private var emptyListState: some View {
    VStack(spacing: 8) {
      Text(trimmedQuery.isEmpty ? "No memories yet" : "No matching memories")
        .font(Typography.scaled(14.5, .medium, relativeTo: .callout))
        .foregroundStyle(Palette.ink2)
      if !trimmedQuery.isEmpty {
        Button("Clear search") {
          query = ""
        }
        .buttonStyle(.quiet(.small))
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 14)
  }

  private func entryRow(_ entry: MemoryEntry) -> some View {
    let canEdit = memory.canUpdate(.bot, entry: entry)
    let canDelete = memory.canDelete(.bot, entry: entry)
    let externalURL = entry.validExternalURL

    return NavigationLink {
      BotMemoryEntryView(host: host, bot: bot, entryId: entry.id)
    } label: {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(verbatim: entry.title)
            .font(Typography.scaled(15, .medium, relativeTo: .body))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          if entry.isReadOnly {
            Image(icon: .lock)
              .font(Typography.icon(11))
              .foregroundStyle(Palette.faint)
              .accessibilityLabel("Read-only")
          }
        }
        if !entry.description.isEmpty {
          Text(verbatim: entry.description)
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink2)
            .lineLimit(2)
        }
        HStack(spacing: 5) {
          MemoryWriterMark(agentId: entry.source.agentId, size: 11)
          Text(verbatim: MemoryText.writer(entry, on: host))
          Text(verbatim: "·")
          Text(verbatim: BotV2Labels.relativeTime(entry.updatedAt))
        }
        .font(Typography.scaled(11.5, relativeTo: .caption2))
        .foregroundStyle(Palette.ink3)
      }
      .padding(.vertical, 2)
    }
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if canDelete {
        Button {
          pendingDelete = entry
        } label: {
          Label("Delete", image: .trash)
        }
        .tint(Palette.danger)
        .disabled(!online)
      }

      if canEdit {
        Button {
          editingEntryId = entry.id
        } label: {
          Label("Edit", image: .edit)
        }
        .tint(Palette.primaryInk)
        .disabled(!online)
      }
    }
    .contextMenu {
      if canEdit {
        Button("Edit", image: .edit) {
          editingEntryId = entry.id
        }
        .disabled(!online)
      }

      Button("Copy Markdown", image: .copy) {
        copyMarkdown(entry)
      }

      if let externalURL {
        Link(destination: externalURL) {
          Label("Open externally", image: .external)
        }
      }

      if canDelete {
        Divider()

        Button("Delete\u{2026}", image: .trash, role: .destructive) {
          pendingDelete = entry
        }
        .destructiveMenuIcon()
        .disabled(!online)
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
    .disabled(!online || loading)
  }

  private var manageSettingsSection: some View {
    Section {
      NavigationLink {
        HostMemoryPage(host: host)
      } label: {
        Label("Manage all in Settings › Memory", image: .layers)
      }
    }
  }

  // MARK: External Search & Actions

  private func runExternalSearch(immediate: Bool = false) async {
    let q = trimmedQuery
    guard !q.isEmpty, online, botStatus.isExternal, botStatus.isReady else {
      externalSearch = MemorySearchPage()
      return
    }
    externalSearch.loading = true
    externalSearch.error = nil
    if !immediate {
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
    }
    do {
      let page = try await memory.query(scope, query: q, offset: 0, limit: HostMemory.pageSize)
      guard !Task.isCancelled else { return }
      externalSearch = MemorySearchPage(
        items: page.items, hasMore: page.hasMore, total: page.total, mode: page.mode, loading: false)
    } catch {
      guard !Task.isCancelled else { return }
      externalSearch = MemorySearchPage(loading: false, error: MemoryText.failure(error))
    }
  }

  private func loadMoreExternalSearch() async {
    let q = trimmedQuery
    guard !q.isEmpty, online, externalSearch.hasMore, !externalSearch.loadingMore else { return }
    externalSearch.loadingMore = true
    do {
      let page = try await memory.query(
        scope, query: q, offset: externalSearch.items.count, limit: HostMemory.pageSize)
      let seen = Set(externalSearch.items.map(\.id))
      externalSearch.items.append(contentsOf: page.items.filter { !seen.contains($0.id) })
      externalSearch.hasMore = page.hasMore
      externalSearch.total = page.total ?? externalSearch.total
      externalSearch.mode = page.mode ?? externalSearch.mode
      externalSearch.loadingMore = false
    } catch {
      externalSearch.loadingMore = false
      failure = MemoryText.failure(error)
    }
  }

  private func answer(_ proposal: BotMemoryProposal, remember: Bool) {
    busyProposalId = proposal.id
    Task {
      defer { busyProposalId = nil }
      do {
        try await host.answerBotMemoryProposal(botId: bot.id, proposal: proposal, remember: remember)
        if remember { await memory.readLayer(scope) }
      } catch {
        failure = host.words(for: error)
      }
    }
  }

  private func copyMarkdown(_ entry: MemoryEntry) {
    UIPasteboard.general.string = MemoryText.markdown(for: entry)
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    app?.toast = Toast(
      message: String(localized: "Copied memory"),
      action: String(localized: "OK"),
      seconds: 2.5
    ) {}
  }

  private func remove(_ entry: MemoryEntry) {
    Task {
      do {
        try await memory.remove(scope, id: entry.id)
        externalSearch.items.removeAll { $0.id == entry.id }
      } catch {
        failure = MemoryText.failure(error)
      }
    }
  }
}

// MARK: - Bot Memory Entry Page

struct BotMemoryEntryView: View {
  let host: HostModel
  let bot: BotView
  let entryId: String

  @Environment(AppModel.self) private var app: AppModel?
  @Environment(\.dismiss) private var dismiss

  @State private var editing = false
  @State private var moving = false
  @State private var confirmDelete = false
  @State private var fetchingEntry = false
  @State private var fetchError: String?
  @State private var failure: String?

  private var memory: HostMemory { HostMemory.of(host) }
  private var scope: MemoryScope { .bot(bot.id) }
  private var online: Bool { host.state.isConnected }
  private var botStatus: MemoryLayerBackendStatus { memory.layerStatus(.bot) }

  private var entry: MemoryEntry? {
    memory.entry(scope, id: entryId)
  }

  private func isReadOnly(_ entry: MemoryEntry) -> Bool {
    let caps = botStatus.resolvedCapabilities
    return entry.isReadOnly || (!caps.update && !caps.delete)
  }

  var body: some View {
    Group {
      if let entry {
        let canEdit = memory.canUpdate(.bot, entry: entry)
        let canDelete = memory.canDelete(.bot, entry: entry)
        let canMove = memory.canMoveToGlobal(from: .bot, entry: entry)
        let externalURL = entry.validExternalURL

        Form {
          Section {
            VStack(alignment: .leading, spacing: 8) {
              HStack(spacing: 6) {
                KindTag(Text(verbatim: bot.name), icon: .bot)
                if botStatus.isExternal {
                  MemoryProviderSourcePill(
                    host: host,
                    backendId: botStatus.backendId,
                    name: memory.backendDisplayName(botStatus.backendId),
                    state: botStatus.state,
                    fallbackToMemorySettings: true
                  )
                }
                if isReadOnly(entry) {
                  KindTag(Text("Read-only"), icon: .lock)
                }
              }
              Text(verbatim: entry.title)
                .font(Typography.scaled(20, .semibold, relativeTo: .title3))
                .foregroundStyle(Palette.ink)
                .textSelection(.enabled)
              if !entry.description.isEmpty {
                Text(verbatim: entry.description)
                  .font(Typography.scaled(14.5, relativeTo: .callout))
                  .foregroundStyle(Palette.ink2)
                  .textSelection(.enabled)
              }
              byline(entry)
                .padding(.top, 2)
            }
            .padding(.vertical, 4)

            if !entry.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              MarkdownText(markdown: entry.body)
                .padding(.vertical, 6)
            }
          }

          Section {
            Button {
              copyMarkdown(entry)
            } label: {
              Label("Copy Markdown", image: .copy)
                .foregroundStyle(Palette.ink)
            }

            if let externalURL {
              Link(destination: externalURL) {
                Label("Open externally", image: .external)
                  .foregroundStyle(Palette.primaryInk)
              }
            }

            if canMove {
              Button {
                moveToGlobal(entry)
              } label: {
                HStack {
                  Label("Move to global", image: .globe)
                    .foregroundStyle(Palette.ink)
                  Spacer()
                  if moving {
                    DotMatrix(phase: .chase, size: 13, tint: Palette.primaryInk)
                  }
                }
              }
              .disabled(!online || moving)
            }

            if canDelete {
              Button(role: .destructive) {
                confirmDelete = true
              } label: {
                Label("Delete\u{2026}", image: .trash)
              }
              .disabled(!online || moving)
            }
          }
        }
        .deskForm()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          if canEdit {
            ToolbarItem(placement: .topBarTrailing) {
              Button("Edit") {
                editing = true
              }
              .disabled(!online)
            }
          }
        }
        .navigationDestination(isPresented: $editing) {
          MemoryEntryPage(host: host, scope: scope, id: entry.id, startEditing: true)
        }
        .alert("Delete \u{201C}\(entry.title)\u{201D}?", isPresented: $confirmDelete) {
          Button("Delete", role: .destructive) { remove(entry) }
          Button("Cancel", role: .cancel) {}
        } message: {
          Text("It is removed from \(bot.name)\u{2019}s memory, and won\u{2019}t be used in future chats.")
        }
      } else if botStatus.isDegraded {
        Form {
          Section {
            MemoryDegradedCard(host: host, layer: .bot, status: botStatus)
          }
        }
        .deskForm()
      } else if fetchingEntry {
        DotMatrix(phase: .chase, size: 16, tint: Palette.ink3)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Palette.desk.ignoresSafeArea())
      } else if let error = fetchError {
        ContentUnavailableView {
          Label("Something went wrong", image: .alert)
        } description: {
          Text("Memory could not be read: \(error)")
        } actions: {
          Button("Try again") { Task { await loadEntry() } }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.desk.ignoresSafeArea())
      } else {
        ContentUnavailableView("This memory entry is no longer here.", image: .brain)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Palette.desk.ignoresSafeArea())
      }
    }
    .task {
      await memory.follow()
    }
    .task(id: "\(host.id)/\(bot.id)/\(entryId)/\(online)") {
      await loadEntry()
    }
    .failureAlert($failure)
  }

  private func loadEntry() async {
    guard online else { return }
    await memory.want(scope)
    guard !botStatus.isDegraded else { return }
    let needFetch = entry == nil || botStatus.isExternal
    guard needFetch else { return }
    if entry == nil { fetchingEntry = true }
    defer { fetchingEntry = false }
    do {
      _ = try await memory.fetchEntry(scope, id: entryId)
      fetchError = nil
    } catch {
      if entry == nil { fetchError = MemoryText.failure(error) }
    }
  }

  private func byline(_ entry: MemoryEntry) -> some View {
    let when = Date(timeIntervalSince1970: entry.updatedAt / 1000).formatted(.relative(presentation: .named))
    return HStack(spacing: 5) {
      if let agentId = entry.source.agentId {
        AgentMark(agentId, size: 12)
      } else {
        Image(icon: .user).font(Typography.icon(13))
      }
      Text(verbatim: MemoryText.writer(entry, on: host))
        .fontWeight(.medium)
        .foregroundStyle(Palette.ink2)
      Text(verbatim: "·")
      entry.changedSinceWritten ? Text("Changed \(when)") : Text("Written \(when)")
    }
    .font(Typography.scaled(12, relativeTo: .caption))
    .foregroundStyle(Palette.ink3)
  }

  private func copyMarkdown(_ entry: MemoryEntry) {
    UIPasteboard.general.string = MemoryText.markdown(for: entry)
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    app?.toast = Toast(
      message: String(localized: "Copied memory"),
      action: String(localized: "OK"),
      seconds: 2.5
    ) {}
  }

  private func moveToGlobal(_ entry: MemoryEntry) {
    moving = true
    Task {
      defer { moving = false }
      do {
        let draft = MemoryDraft(title: entry.title, description: entry.description, body: entry.body)
        _ = try await memory.save(.global, id: nil, draft: draft)
        try await memory.remove(scope, id: entry.id)
        app?.toast = Toast(
          message: String(localized: "Moved to Global memory"),
          action: String(localized: "OK"),
          seconds: 2.5
        ) {}
        dismiss()
      } catch {
        failure = MemoryText.failure(error)
      }
    }
  }

  private func remove(_ entry: MemoryEntry) {
    Task {
      do {
        try await memory.remove(scope, id: entry.id)
        dismiss()
      } catch {
        failure = MemoryText.failure(error)
      }
    }
  }
}
