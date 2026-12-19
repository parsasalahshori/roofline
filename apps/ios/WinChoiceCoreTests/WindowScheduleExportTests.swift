import Foundation
import RooflineCore
import XCTest

final class WindowScheduleExportTests: XCTestCase {
    func testCSVFormulaNeutralizationForAllPrefixes() {
        let items = [
            WindowScheduleItem(room: "=1+1", window: "+cmd", widthIn: 36, heightIn: 48, style: "-2*3", color: "@SUM(A1)", method: "\tMethod", notes: "\rNote"),
        ]
        let csv = WindowScheduleExport.csv(items: items)
        let lines = csv.components(separatedBy: "\r\n")
        XCTAssertEqual(lines[0], "Room,Window,Width (in),Height (in),Style,Color,Method,Notes")
        XCTAssertEqual(lines[1], "'=1+1,'+cmd,36,48,'-2*3,'@SUM(A1),'\tMethod,\"'\rNote\"")
    }

    func testSummaryFormattingDeterministic() {
        let date = Date(timeIntervalSince1970: 1_792_152_000)
        let utc = TimeZone(secondsFromGMT: 0)!
        let items = [
            WindowScheduleItem(room: "Living room", window: "Front", widthIn: 71.25, heightIn: 59.375, style: "Slider, 2 panes", color: "White", method: "Depth sensor", notes: "Check"),
        ]
        let summary = WindowScheduleExport.summary(address: "305 Ridgeway Dr", date: date, items: items, timeZone: utc)
        XCTAssertTrue(summary.contains("WinChoice Window Schedule"))
        XCTAssertTrue(summary.contains("Address: 305 Ridgeway Dr"))
        XCTAssertTrue(summary.contains("Total windows: 1"))
        XCTAssertTrue(summary.contains("Living room (1)"))
        XCTAssertTrue(summary.contains("71 1/4 × 59 3/8 in"))
    }
}
