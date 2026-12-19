import Foundation
import RooflineCore

let windowScheduleExportChecks: [Check] = [
    Check("WindowScheduleExport: CSV header, formatting, quoting, and formula injection neutralization") { ctx in
        let items = [
            WindowScheduleItem(
                room: "Kitchen",
                window: "Over the sink",
                widthIn: 35.625,
                heightIn: 59.625,
                style: "Double-hung",
                color: "White",
                method: "Depth sensor · about 1/8 in",
                notes: "Clear, \"top\" pane"
            ),
            WindowScheduleItem(
                room: "",
                window: "=CMD('calc')",
                widthIn: nil,
                heightIn: nil,
                style: "+1+1",
                color: "-2+3",
                method: "@SUM(1,2)",
                notes: "\t=evil\r\nnext"
            ),
            WindowScheduleItem(
                room: "Den",
                window: "\r=1+1",
                widthIn: 24,
                heightIn: 36,
                style: nil,
                color: nil,
                method: "Card photo",
                notes: ""
            ),
        ]

        let csv = WindowScheduleExport.csv(items: items)
        let lines = csv.components(separatedBy: "\r\n")
        ctx.equal(lines.first, "Room,Window,Width (in),Height (in),Style,Color,Method,Notes")
        ctx.equal(lines.last, "", "CSV ends with CRLF")

        // Row 1: fractions and RFC 4180 quote doubling
        ctx.equal(lines[1], "Kitchen,Over the sink,35 5/8,59 5/8,Double-hung,White,Depth sensor · about 1/8 in,\"Clear, \"\"top\"\" pane\"")

        // Row 2: formula prefixes =, +, -, @, \t neutralized with leading '
        let row2 = lines[2]
        ctx.equal(row2, "Other,'=CMD('calc'),,,'+1+1,'-2+3,\"'@SUM(1,2)\",\"'\t=evil")
        ctx.equal(lines[3], "next\"")

        // Row 4: leading \r formula prefix neutralized and quoted
        let row4 = lines[4]
        ctx.equal(row4, "Den,\"'\r=1+1\",24,36,,,Card photo,")
        ctx.equal(WindowScheduleExport.csvCell("\r=1+1"), "\"'\r=1+1\"")
    },
    Check("WindowScheduleExport: deterministic filenames and room-by-room text summary") { ctx in
        let fixedDate = Date(timeIntervalSince1970: 1_792_152_000) // 2026-10-16T12:00:00Z
        let utc = TimeZone(secondsFromGMT: 0)!
        ctx.equal(WindowScheduleExport.csvFilename(date: fixedDate, timeZone: utc), "winchoice-windows-2026-10-16.csv")
        ctx.equal(WindowScheduleExport.summaryFilename(date: fixedDate, timeZone: utc), "winchoice-windows-2026-10-16.txt")

        let items = [
            WindowScheduleItem(room: "Kitchen", window: "Sink", widthIn: 35.625, heightIn: 47.875, style: "Slider", color: "Black", method: "Depth sensor", notes: "Check corners"),
            WindowScheduleItem(room: "kitchen", window: "Side", widthIn: 23.5, heightIn: 35.75, style: "Picture", color: nil, method: "Card photo", notes: ""),
            WindowScheduleItem(room: "", window: "Hall 1", widthIn: nil, heightIn: nil, style: nil, color: nil, method: "Room scan", notes: ""),
        ]

        let text = WindowScheduleExport.summary(address: "305 Ridgeway Dr, Little Rock, AR", date: fixedDate, items: items, timeZone: utc)
        ctx.expect(text.contains("WinChoice Window Schedule"))
        ctx.expect(text.contains("Address: 305 Ridgeway Dr, Little Rock, AR"))
        ctx.expect(text.contains("Date: Oct 16, 2026"))
        ctx.expect(text.contains("Total windows: 3"))
        ctx.expect(text.contains("Kitchen (2)"))
        ctx.expect(text.contains("- Sink: 35 5/8 × 47 7/8 in · Slider · Black · Depth sensor (Check corners)"))
        ctx.expect(text.contains("- Side: 23 1/2 × 35 3/4 in · Picture · Card photo"))
        ctx.expect(text.contains("Other (1)"))
        ctx.expect(text.contains("- Hall 1: Pending size · Room scan"))
    },
    Check("ServerURLPolicy: HTTPS enforcement for Release servers and legal URLs") { ctx in
        // Server URLs
        ctx.expect(ServerURLPolicy.validatedServerURL("https://api.winchoice.example", allowLocalHTTP: false) != nil)
        ctx.expect(ServerURLPolicy.validatedServerURL("http://api.winchoice.example", allowLocalHTTP: false) == nil, "Release rejects plain HTTP")
        ctx.expect(ServerURLPolicy.validatedServerURL("http://localhost:4500", allowLocalHTTP: false) == nil, "Release rejects http://localhost")
        ctx.expect(ServerURLPolicy.validatedServerURL("http://localhost:4500", allowLocalHTTP: true) != nil, "Debug/Tester allows http://localhost")
        ctx.expect(ServerURLPolicy.validatedServerURL("ftp://api.winchoice.example", allowLocalHTTP: true) == nil)
        ctx.expect(ServerURLPolicy.validatedServerURL("  ", allowLocalHTTP: true) == nil)

        // Legal URLs (privacyUrl / termsUrl)
        ctx.expect(ServerURLPolicy.validatedLegalURL("https://winchoice.example/privacy", allowDebugLocalhost: false) != nil)
        ctx.expect(ServerURLPolicy.validatedLegalURL("http://winchoice.example/privacy", allowDebugLocalhost: true) == nil, "Non-loopback HTTP legal URL always rejected")
        ctx.expect(ServerURLPolicy.validatedLegalURL("javascript:alert(1)", allowDebugLocalhost: true) == nil)
        ctx.expect(ServerURLPolicy.validatedLegalURL("http://localhost:4500/policies/winchoice/privacy", allowDebugLocalhost: false) == nil)
        ctx.expect(ServerURLPolicy.validatedLegalURL("http://localhost:4500/policies/winchoice/privacy", allowDebugLocalhost: true) != nil)
        ctx.expect(ServerURLPolicy.validatedLegalURL("http://127.0.0.1:4500/policies/winchoice/terms", allowDebugLocalhost: true) != nil)
    },
]
