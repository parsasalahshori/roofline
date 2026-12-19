import Foundation
import RooflineCore
import SwiftUI
import UniformTypeIdentifiers

extension HomeownerStore {
    /// Converts current measured windows (server + on-phone outbox) into deterministic export items.
    func windowScheduleItems() -> [WindowScheduleItem] {
        windowRows.map { row in
            let styleName: String? = row.style.map { key in
                styles.first(where: { $0.key == key })?.label ?? Self.styleLabel(key)
            }
            let colorName: String? = row.colorKey.flatMap { key in
                brand.windowColors.first(where: { $0.key == key })?.label ?? key.capitalized
            }
            var noteParts: [String] = []
            if let wf = row.windowFrame {
                noteParts.append(wf.line)
            }
            if row.needsCheck {
                let reason = row.reasons.first?.trimmingCharacters(in: .whitespacesAndNewlines)
                noteParts.append(reason?.isEmpty == false ? reason! : "Review recommended")
            }
            return WindowScheduleItem(
                room: row.room,
                window: row.title,
                widthIn: row.widthIn,
                heightIn: row.heightIn,
                style: styleName,
                color: colorName,
                method: row.methodLine,
                notes: noteParts.joined(separator: "; ")
            )
        }
    }

    func windowScheduleCSV() -> String {
        WindowScheduleExport.csv(items: windowScheduleItems())
    }

    func windowScheduleSummary(date: Date = Date()) -> String {
        WindowScheduleExport.summary(
            address: address,
            date: date,
            items: windowScheduleItems(),
            brandName: brand.name,
            timeZone: timeZone
        )
    }
}

/// Shareable CSV file backed by the WinChoice-owned `WinChoiceExports` temp directory.
struct WindowScheduleCSVTransferable: Transferable {
    let filename: String
    let content: String

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .commaSeparatedText) { item in
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("WinChoiceExports", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(item.filename)
            try Data(item.content.utf8).write(to: url, options: [.atomic])
            return SentTransferredFile(url)
        }
    }
}

/// Toolbar menu exposing CSV and readable summary `ShareLink` exports when measured windows exist.
struct WindowScheduleExportMenu: View {
    @Environment(HomeownerStore.self) private var store

    var body: some View {
        let csv = store.windowScheduleCSV()
        let csvName = WindowScheduleExport.csvFilename(timeZone: store.timeZone)
        let summary = store.windowScheduleSummary()
        Menu {
            ShareLink(
                item: WindowScheduleCSVTransferable(filename: csvName, content: csv),
                preview: SharePreview("Window Schedule (CSV)", icon: Image(systemName: "tablecells"))
            ) {
                Label("Export CSV (.csv)", systemImage: "tablecells")
            }
            ShareLink(
                item: summary,
                preview: SharePreview("Window Schedule Summary", icon: Image(systemName: "doc.plaintext"))
            ) {
                Label("Share summary (.txt)", systemImage: "doc.plaintext")
            }
        } label: {
            Image(systemName: WCIcon.upload.symbol)
                .frame(minWidth: Theme.minTap, minHeight: Theme.minTap)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Export window schedule")
        .accessibilityHint("Share measured windows as a CSV spreadsheet or text summary")
        .accessibilityIdentifier("export-window-schedule")
    }
}
