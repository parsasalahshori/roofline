import RooflineCore
import SwiftUI

/// 10 Your windows (ios-hw-10): every measured window with its size, "Did we miss any?" against what homes like theirs
/// have, and the way on to the estimate.
struct ListScreen: View {
    @Environment(HomeownerStore.self) private var store
    @State private var actionRow: WindowRow?
    @State private var askTotal = false
    @State private var total = 8

    private var rows: [WindowRow] { store.windowRows }

    private func addRoom() {
        store.path = store.stack(to: .rooms)
        store.noteStep(.rooms)
    }

    var body: some View {
        List {
            if !rows.isEmpty {
                Section {
                    SummaryRow(rows: rows)
                } header: {
                    JourneyHeader { JourneyLead("Sizes are the inside of each frame, in inches.") }
                }
                // One group per room, each with its own "add a window" row
                ForEach(WindowGroups.group(rows, roomOrder: store.rooms)) { group in
                    Section {
                        ForEach(group.rows) { row in
                            WindowListRow(row: row, action: { actionRow = row }, retry: { Task { await store.retry(row.id) } }, remeasure: { Task { await store.measureAgain(row) } })
                                .listRowBackground(rowBackground(highlighted: row.id == store.justSavedId))
                                .animation(.easeOut(duration: 0.4), value: store.justSavedId)
                                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                    Button(role: .destructive) {
                                        Task { await store.removeWindow(row.id) }
                                    } label: {
                                        Label("Remove", systemImage: "trash")
                                    }
                                    Button {
                                        Task { await store.measureAgain(row) }
                                    } label: {
                                        Label("Re-measure", systemImage: WCIcon.refresh.symbol)
                                    }
                                    .tint(Color(.systemGray))
                                }
                                .contextMenu {
                                    Button { Task { await store.measureAgain(row) } } label: {
                                        Label("Re-measure", systemImage: WCIcon.refresh.symbol)
                                    }
                                    Button(role: .destructive) { Task { await store.removeWindow(row.id) } } label: {
                                        Label("Remove", systemImage: "trash")
                                    }
                                }
                        }
                        AddRow(title: "Add a window in \(group.room)") { store.measure(room: group.room) }
                    } header: {
                        Text(group.header).foregroundStyle(Theme.ink2)
                    }
                }
                Section {
                    AddRow(title: "Add another room") { addRoom() }
                }
            }
            if store.sendingCount > 0 || !store.failedItems.isEmpty { Section { sendingNote } }
            if store.heldCount > 0 { Section { heldNote } }
            Section {
                missRow
                if rows.isEmpty {
                    AddRow(title: "Measure a window") { addRoom() }
                }
            } header: {
                if rows.isEmpty { JourneyHeader { JourneyLead("Sizes are the inside of each frame, in inches.") } }
            }
            JourneyListFooter()
        }
        .listStyle(.insetGrouped)
        .hiNav(title: rows.isEmpty ? "No windows yet" : "\(rows.count) window\(rows.count == 1 ? "" : "s") measured", display: .large) {
            HStack(spacing: 4) {
                if !rows.isEmpty { WindowScheduleExportMenu() }
                NavTextButton(title: "Add") { addRoom() }
            }
        }
        .wcFooter {
            WCPrimaryButton(title: footerTitle, icon: .arrow, isEnabled: !rows.isEmpty) {
                Task { await store.continueFromList() }
            }
        }
        .confirmationDialog(actionRow.map { "\($0.title) · \($0.sizeTextWithUnit)" } ?? "", isPresented: Binding(get: { actionRow != nil }, set: { if !$0 { actionRow = nil } }), titleVisibility: .visible, presenting: actionRow) { row in
            Button("Re-measure") { Task { await store.measureAgain(row) } }
            Button("Remove this window", role: .destructive) { Task { await store.removeWindow(row.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { row in
            Text("Your current size is kept until you save the new one.")
        }
        .sheet(isPresented: $askTotal) { TotalSheet(initial: total) { n in Task { await store.setTotalWindows(n) } } }
        .onAppear {
            total = store.quote.map { max($0.windowCount, rows.count + 1) } ?? max(rows.count + 1, store.windowEstimate?.high ?? 8)
        }
    }

    private var footerTitle: String {
        if store.hasBooking { return store.unstyledCount > 0 ? "Choose window styles" : "Back to My order" }
        return "Customize your windows"
    }

    /// The row's ground: the grouped row colour, with a green wash for the window just saved.
    private func rowBackground(highlighted: Bool) -> some View {
        ZStack {
            Theme.surface
            if highlighted { Theme.okTint }
        }
    }

    /// "Did we miss any?": what homes like theirs have, and "I have more" for telling us the real count.
    private var missRow: some View {
        AdaptiveStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Did we miss any?").font(.headline).foregroundStyle(Theme.ink)
                Text(WindowCountHint.detail(measured: rows.count, estimate: store.windowEstimate))
                    .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("I have more") { askTotal = true }
                .buttonStyle(.bordered)
                .controlSize(.large)
                .tint(Theme.ink)
                .accessibilityHint("Tell us how many windows your home has")
        }
        .padding(.vertical, 4)
    }

    /// Windows wait on the phone for their style: said plainly, only while there are any.
    private var heldNote: some View {
        Label {
            Text("Saved on this phone. They're sent to \(store.brand.name) when you pick styles.")
                .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: WCIcon.lock.symbol).symbolRenderingMode(.hierarchical).foregroundStyle(Theme.ink2)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var sendingNote: some View {
        if let first = store.failedItems.first {
            VStack(alignment: .leading, spacing: 8) {
                Label {
                    Text(first.lastError ?? "A window could not be sent.")
                        .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: WCIcon.alert.symbol).symbolRenderingMode(.hierarchical).foregroundStyle(Theme.warnText)
                }
                .accessibilityElement(children: .combine)
                if store.failedItems.count > 1 {
                    Button {
                        Task {
                            for item in store.failedItems { await store.retry(item.id) }
                        }
                    } label: {
                        Label("Retry all", systemImage: WCIcon.refresh.symbol)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.regular)
                    .tint(Theme.ink)
                    .frame(minHeight: Theme.minTap, alignment: .leading)
                    .accessibilityLabel("Retry sending all failed windows")
                }
            }
        } else if let held = store.heldBackNote {
            // The server asked the phone to wait: its sentence, calmly. They go by themselves when the wait is over.
            Label {
                Text("Saved on this phone. \(held)")
                    .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: WCIcon.clock.symbol).symbolRenderingMode(.hierarchical).foregroundStyle(Theme.ink2)
            }
            .accessibilityElement(children: .combine)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    ProgressView()
                    Text(store.offline ? "Saved on this phone. They send when you're back online." : "Sending \(store.sendingCount) window\(store.sendingCount == 1 ? "" : "s")…")
                        .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                if store.offline {
                    Button {
                        Task { await store.syncWindows() }
                    } label: {
                        Label("Try again", systemImage: WCIcon.refresh.symbol)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.regular)
                    .tint(Theme.ink)
                    .frame(minHeight: Theme.minTap, alignment: .leading)
                    .accessibilityLabel("Retry sending windows")
                }
            }
        }
    }
}

/// "6 windows measured": one calm line above the list.
private struct SummaryRow: View {
    let rows: [WindowRow]

    var body: some View {
        Label {
            Text("\(rows.count) measured").font(.headline).foregroundStyle(Theme.ink)
        } icon: {
            FilledSymbol(name: "checkmark.circle.fill", fill: Theme.okText)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(rows.count) window\(rows.count == 1 ? "" : "s") measured.")
    }
}

/// "Add a window in Kitchen": an accent row at the end of a group.
private struct AddRow: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: { Haptics.tap(); action() }) {
            Label {
                Text(title)
            } icon: {
                FilledSymbol(name: "plus.circle.fill", fill: Theme.buttonFill, glyph: .white)
            }
            .frame(maxWidth: .infinity, minHeight: Theme.minTap, alignment: .leading)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(title)
    }
}

/// A measured window as a row: its number, name and how it was measured, its size on the right. Used by the list and by the status screen.
struct WindowListRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let row: WindowRow
    var highlighted = false
    let action: () -> Void
    /// "Retry" under a window that could not be sent; nil where a row has no way to send it again (the status screen).
    var retry: (() -> Void)?
    /// Optional one-tap re-measure action (used by accessibility & swipe/context menus).
    var remeasure: (() -> Void)? = nil

    private var large: Bool { typeSize.isAccessibilitySize }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            rowButton
            if case .failed = row.send, let retry {
                retryButton(retry)
            }
        }
        .background(highlighted ? Theme.okTint : Color.clear)
        .animation(.easeOut(duration: 0.4), value: highlighted)
    }

    /// The window's number in a circle (the system's own numbered symbols to 50).
    @ViewBuilder private var numberBadge: some View {
        if (1...50).contains(row.number) {
            FilledSymbol(name: "\(row.number).circle.fill", fill: Theme.ink2)
                .font(.title2)
                .frame(width: 28)
        } else {
            Text("\(row.number)")
                .font(.footnote.weight(.bold)).monospacedDigit()
                .foregroundStyle(.white)
                .frame(width: 28, height: 28)
                .background(Theme.ink2, in: Circle())
        }
    }

    private var rowButton: some View {
        Button(action: action) {
            HStack(alignment: large ? .top : .center, spacing: 12) {
                numberBadge
                    .padding(.top, large ? 4 : 0)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title).font(.body.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(nil)
                    secondLine
                    if let line = row.windowSizeLine {
                        Text(line).font(.footnote.weight(.medium)).foregroundStyle(Theme.ink2).lineLimit(nil)
                    }
                    if let line = row.standardSizeLine {
                        Text(line).font(.footnote).foregroundStyle(Theme.ink2).lineLimit(nil)
                    }
                    // With large text the size goes under the name instead of beside it
                    if large { trailingMeta }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .multilineTextAlignment(.leading)
                if !large { trailingMeta }
            }
            .padding(.vertical, 6)
            .frame(minHeight: Theme.minTap)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Window \(row.number), \(row.title). \(row.spokenSize). \(statusWords)\(row.hasSize ? ". \(row.confidenceTier.label)" : "")\(row.spokenWindowSize.map { ". \($0)" } ?? "")\(row.standardSizeLine.map { ". \($0)" } ?? "")")
        .accessibilityHint("Opens options to re-measure or remove this window")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Re-measure") {
            if let remeasure { remeasure() } else { action() }
        }
        .accessibilityAction(named: "Edit") { action() }
    }

    /// Under a failed window, in line with its name: a large bordered button (the same as "I have more"), so the target is over 44 pt.
    private func retryButton(_ retry: @escaping () -> Void) -> some View {
        Button {
            Haptics.tap()
            retry()
        } label: {
            Label("Retry", systemImage: WCIcon.refresh.symbol)
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .tint(Theme.ink)
        .padding(.leading, large ? 0 : 40)
        .padding(.bottom, 8)
        .accessibilityLabel("Retry sending window \(row.number)")
        .accessibilityIdentifier("retry-window-\(row.number)")
    }

    private var isFailedSend: Bool {
        if case .failed = row.send { return true }
        return false
    }

    private var trailingMeta: some View {
        VStack(alignment: large ? .leading : .trailing, spacing: 4) {
            sizeView
            if row.hasSize && !isFailedSend {
                WCTag(text: row.confidenceTier.shortLabel, kind: confidenceTagKind(row.confidenceTier))
            }
        }
    }

    @ViewBuilder private var sizeView: some View {
        if row.hasSize, let w = row.widthIn, let h = row.heightIn {
            if large {
                SizeText(widthIn: w, heightIn: h, size: 17, weight: .bold, relativeTo: .body)
            } else {
                SizeText(widthIn: w, heightIn: h, size: 17, weight: .bold, relativeTo: .body).fixedSize()
            }
        } else {
            Text("Size after upload").font(.footnote).foregroundStyle(Theme.ink2)
        }
    }

    private var statusWords: String {
        switch row.send {
        case .sent: return row.methodLine
        case .sending: return "Sending."
        case .waiting: return "Waiting for a connection."
        case .needsStyle: return "Needs a style."
        case .failed(let m): return "Could not be sent. \(m)"
        }
    }

    @ViewBuilder private var secondLine: some View {
        switch row.send {
        case .failed(let m):
            Label {
                Text("Not sent, measure again").font(.subheadline.weight(.medium)).foregroundStyle(Theme.warnText)
            } icon: {
                Image(systemName: WCIcon.alert.symbol).symbolRenderingMode(.hierarchical).foregroundStyle(Theme.warnText)
            }
            .accessibilityHint(m)
        default:
            Text(row.methodLine)
                .font(.subheadline)
                .foregroundStyle(Theme.ink2)
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func confidenceTagKind(_ tier: MeasurementConfidenceTier) -> WCTag.Kind {
        switch tier {
        case .high: return .ok
        case .medium: return .plain
        case .low, .implausible: return .warn
        }
    }
}

/// "I have more": how many windows does the home have in all? (1 to 80; measured ones included.)
private struct TotalSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var count: Int
    let onSave: (Int?) -> Void

    init(initial: Int, onSave: @escaping (Int?) -> Void) {
        _count = State(initialValue: initial)
        self.onSave = onSave
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("How many windows does your home have?")
                .font(.title2.weight(.bold)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text("Count the ones you measured too. We'll price the rest from your home's size.")
                .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            Stepper(value: $count, in: WindowTotal.min...WindowTotal.max) {
                Text("\(count)")
                    .font(.largeTitle.weight(.bold)).monospacedDigit().foregroundStyle(Theme.ink)
                    .accessibilityLabel("\(count) windows")
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
            .wcCard()
            WCPrimaryButton(title: "Save") {
                onSave(count)
                dismiss()
            }
            Button("Use my home's usual count") {
                onSave(nil)
                dismiss()
            }
            .frame(maxWidth: .infinity, minHeight: Theme.minTap)
        }
        .padding(Theme.gutter)
        .padding(.top, 8)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.ground.ignoresSafeArea())
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }
}
