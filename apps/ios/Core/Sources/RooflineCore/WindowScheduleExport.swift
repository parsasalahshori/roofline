import Foundation

/// One row of a homeowner's exported window schedule.
public struct WindowScheduleItem: Equatable, Sendable {
    public var room: String
    public var window: String
    public var widthIn: Double?
    public var heightIn: Double?
    public var style: String?
    public var color: String?
    public var method: String
    public var notes: String

    public init(
        room: String,
        window: String,
        widthIn: Double?,
        heightIn: Double?,
        style: String?,
        color: String?,
        method: String,
        notes: String = ""
    ) {
        self.room = room
        self.window = window
        self.widthIn = widthIn
        self.heightIn = heightIn
        self.style = style
        self.color = color
        self.method = method
        self.notes = notes
    }
}

/// Pure, deterministic formatters for exporting a measured window schedule as formula-safe CSV or readable text.
public enum WindowScheduleExport {
    public static let csvHeader = [
        "Room", "Window", "Width (in)", "Height (in)", "Style", "Color", "Method", "Notes",
    ]

    /// Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) with a leading `'`
    /// and applies RFC 4180 CSV quoting.
    public static func csvCell(_ raw: String) -> String {
        let formulaScalars: Set<UnicodeScalar> = ["=", "+", "-", "@", "\t", "\r"]
        let quoteScalars: Set<UnicodeScalar> = [",", "\"", "\n", "\r"]
        let neutralized: String
        if let first = raw.unicodeScalars.first, formulaScalars.contains(first) {
            neutralized = "'" + raw
        } else {
            neutralized = raw
        }
        guard neutralized.unicodeScalars.contains(where: { quoteScalars.contains($0) }) else {
            return neutralized
        }
        return "\"" + neutralized.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    /// Formats a list of windows as a deterministic, formula-safe CSV document.
    public static func csv(items: [WindowScheduleItem]) -> String {
        var lines = [csvHeader.map(csvCell).joined(separator: ",")]
        for item in items {
            let room = item.room.trimmingCharacters(in: .whitespacesAndNewlines)
            let width = item.widthIn.map { SizeWording.text($0) } ?? ""
            let height = item.heightIn.map { SizeWording.text($0) } ?? ""
            let row = [
                room.isEmpty ? "Other" : room,
                item.window,
                width,
                height,
                item.style ?? "",
                item.color ?? "",
                item.method,
                item.notes,
            ]
            lines.append(row.map(csvCell).joined(separator: ","))
        }
        return lines.joined(separator: "\r\n") + "\r\n"
    }

    /// Deterministic filename for CSV export (`winchoice-windows-YYYY-MM-DD.csv`).
    public static func csvFilename(date: Date = Date(), timeZone: TimeZone = .current) -> String {
        "winchoice-windows-\(isoDate(date, timeZone: timeZone)).csv"
    }

    /// Deterministic filename for plain-text summary export (`winchoice-windows-YYYY-MM-DD.txt`).
    public static func summaryFilename(date: Date = Date(), timeZone: TimeZone = .current) -> String {
        "winchoice-windows-\(isoDate(date, timeZone: timeZone)).txt"
    }

    /// Formats a human-readable room-by-room window schedule summary.
    public static func summary(
        address: String,
        date: Date = Date(),
        items: [WindowScheduleItem],
        brandName: String = "WinChoice",
        timeZone: TimeZone = .current
    ) -> String {
        var lines: [String] = []
        lines.append("\(brandName) Window Schedule")
        let trimmedAddress = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedAddress.isEmpty {
            lines.append("Address: \(trimmedAddress)")
        }
        lines.append("Date: \(displayDate(date, timeZone: timeZone))")
        lines.append("Total windows: \(items.count)")

        var roomOrder: [String] = []
        var roomDisplay: [String: String] = [:]
        var grouped: [String: [WindowScheduleItem]] = [:]
        for item in items {
            let cleanRoom = item.room.trimmingCharacters(in: .whitespacesAndNewlines)
            let display = cleanRoom.isEmpty ? "Other" : cleanRoom
            let key = display.lowercased()
            if grouped[key] == nil {
                roomOrder.append(key)
                roomDisplay[key] = display
            }
            grouped[key, default: []].append(item)
        }

        for key in roomOrder {
            let roomName = roomDisplay[key] ?? "Other"
            let roomItems = grouped[key] ?? []
            lines.append("")
            lines.append("\(roomName) (\(roomItems.count))")
            for item in roomItems {
                let sizeText: String
                if let w = item.widthIn, let h = item.heightIn {
                    sizeText = SizeWording.sizeText(widthIn: w, heightIn: h)
                } else {
                    sizeText = "Pending size"
                }
                var details: [String] = [sizeText]
                if let style = item.style?.trimmingCharacters(in: .whitespacesAndNewlines), !style.isEmpty {
                    details.append(style)
                }
                if let color = item.color?.trimmingCharacters(in: .whitespacesAndNewlines), !color.isEmpty {
                    details.append(color)
                }
                if !item.method.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    details.append(item.method)
                }
                var line = "- \(item.window): \(details.joined(separator: " · "))"
                let note = item.notes.trimmingCharacters(in: .whitespacesAndNewlines)
                if !note.isEmpty {
                    line += " (\(note))"
                }
                lines.append(line)
            }
        }
        return lines.joined(separator: "\n") + "\n"
    }

    private static func isoDate(_ date: Date, timeZone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    private static func displayDate(_ date: Date, timeZone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "MMM d, yyyy"
        return f.string(from: date)
    }
}
