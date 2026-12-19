import Foundation
import RooflineCore
import XCTest
@testable import WinChoice

@MainActor
final class SecurityAndFallbackTests: XCTestCase {
    // MARK: SEC-06 Scoped deletion

    func testDeleteAllDataOnlyRemovesWinChoiceOwnedSubdirectories() async throws {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory
        let cachesRoot = try XCTUnwrap(fm.urls(for: .cachesDirectory, in: .userDomainMask).first)

        let unrelatedTemp = tempRoot.appendingPathComponent("unrelated-system-\(UUID().uuidString).tmp")
        let unrelatedCache = cachesRoot.appendingPathComponent("unrelated-cache-\(UUID().uuidString).dat")
        try Data("keep-temp".utf8).write(to: unrelatedTemp)
        try Data("keep-cache".utf8).write(to: unrelatedCache)
        defer {
            try? fm.removeItem(at: unrelatedTemp)
            try? fm.removeItem(at: unrelatedCache)
        }

        var createdOwnedFiles: [URL] = []
        for dir in HomeownerStore.ownedCacheDirectories(fileManager: fm) {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let marker = dir.appendingPathComponent("marker.txt")
            try Data("remove-me".utf8).write(to: marker)
            createdOwnedFiles.append(dir)
        }
        defer {
            for dir in createdOwnedFiles { try? fm.removeItem(at: dir) }
        }

        let h = StoreHarness()
        try await h.open(windows: Array(FakeWindowSpec.mockupSeven.prefix(1)))
        await h.store.deleteAllData()

        for dir in createdOwnedFiles {
            XCTAssertFalse(fm.fileExists(atPath: dir.path), "Expected WinChoice-owned directory \(dir.lastPathComponent) to be deleted")
        }
        XCTAssertTrue(fm.fileExists(atPath: unrelatedTemp.path), "Unrelated temporaryDirectory files must be preserved")
        XCTAssertTrue(fm.fileExists(atPath: unrelatedCache.path), "Unrelated cachesDirectory files must be preserved")
    }

    // MARK: SEC-05 Release server switching & HTTPS enforcement

    func testReleaseBuildCannotSwitchServersAndRejectsNonHTTPSURLs() {
        let releaseAPI = AppEnvironment.makeAPI(url: URL(string: "https://api.winchoice.example")!, slug: "winchoice", switchable: false)
        XCTAssertTrue(releaseAPI is LiveHomeownerAPI, "Release App Store build must use LiveHomeownerAPI directly")
        XCTAssertFalse(releaseAPI is ServerSwitchAPI, "Release App Store build must never wrap in ServerSwitchAPI")

        let testerAPI = AppEnvironment.makeAPI(url: URL(string: "https://api.winchoice.example")!, slug: "winchoice", switchable: true)
        XCTAssertTrue(testerAPI is ServerSwitchAPI)

        // Release ignores saved tester override and rejects HTTP release servers
        UserDefaults.standard.set("http://192.168.1.10:4500", forKey: ServerSetting.key)
        defer { UserDefaults.standard.removeObject(forKey: ServerSetting.key) }

        var httpBrand = Brand.fallback
        httpBrand.server.release = "http://insecure.winchoice.example"
        XCTAssertNil(AppEnvironment.serverURL(brand: httpBrand, isTesterBuild: false), "Non-tester build must reject HTTP release server and ignore saved tester URL")
        XCTAssertEqual(
            AppEnvironment.serverURL(brand: Brand.fallback, isTesterBuild: true)?.absoluteString,
            "http://192.168.1.10:4500"
        )

        // Legal URLs reject insecure or dangerous schemes
        XCTAssertNotNil(ServerURLPolicy.validatedLegalURL("https://winchoice.example/privacy", allowDebugLocalhost: false))
        XCTAssertNil(ServerURLPolicy.validatedLegalURL("http://winchoice.example/privacy", allowDebugLocalhost: true))
        XCTAssertNil(ServerURLPolicy.validatedLegalURL("javascript:alert(1)", allowDebugLocalhost: true))
        XCTAssertNil(ServerURLPolicy.validatedLegalURL("http://localhost:4500/privacy", allowDebugLocalhost: false))
        XCTAssertNotNil(ServerURLPolicy.validatedLegalURL("http://localhost:4500/privacy", allowDebugLocalhost: true))
    }

    // MARK: R2 Status error surfacing & retry

    func testLoadStatusSurfacesOfflineAndServerErrorsAndClearsOnRetry() async throws {
        let h = StoreHarness()
        try await h.open(windows: Array(FakeWindowSpec.mockupSeven.prefix(2)), contact: true, booked: true)

        h.api.offline = true
        await h.store.loadStatus()
        XCTAssertTrue(h.store.offline)
        XCTAssertEqual(h.store.statusError, LiveHomeownerAPI.offlineMessage)

        h.api.offline = false
        await h.fake.failNext(serverError(503, "unavailable", "Status service temporarily unavailable."))
        await h.store.loadStatus()
        XCTAssertEqual(h.store.statusError, "Status service temporarily unavailable.")

        await h.store.loadStatus()
        XCTAssertFalse(h.store.offline)
        XCTAssertNil(h.store.statusError)
        XCTAssertNotNil(h.store.status)
    }

    // MARK: R4 Non-LiDAR fallback & WindowScheduleExport integration

    func testNonLiDARDeviceRecommendsCardAndStoreExportsSchedule() async throws {
        let nonLiDAR = MeasureCapabilities(deviceName: "iPhone 14", corners: true, depthSensor: false, roomScan: false, camera: true)
        let h = StoreHarness(capabilities: nonLiDAR)
        XCTAssertEqual(h.store.defaultMethod, .card)
        XCTAssertTrue(h.store.isAvailable(.card))
        XCTAssertTrue(h.store.isAvailable(.corners))
        XCTAssertFalse(h.store.isAvailable(.roomScan))

        try await h.open(windows: Array(FakeWindowSpec.mockupSeven.prefix(2)))
        let csv = h.store.windowScheduleCSV()
        XCTAssertTrue(csv.hasPrefix("Room,Window,Width (in),Height (in),Style,Color,Method,Notes\r\n"))
        XCTAssertTrue(csv.contains("Living room"))
        XCTAssertTrue(csv.contains("Kitchen"))
        let summary = h.store.windowScheduleSummary()
        XCTAssertTrue(summary.contains("Total windows: 2"))
    }
}
