import Foundation
import RooflineCore

/// Builds the store the app runs on: the real server and the Keychain, or (DEBUG, tests) the in-memory fake.
@MainActor
enum AppEnvironment {
    static var isRunningTests: Bool { ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil }

    /// Where the saved windows and their photos live: Application Support, not backed up (a lost phone's photos should not follow it).
    static func outboxDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("WinChoice", isDirectory: true)
        var dir = base.appendingPathComponent("outbox", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }

    /// The server's address: a tester's saved setting (Debug or TestFlight only), else the brand's for this build.
    /// Release App Store builds (`isTesterBuild == false`) require HTTPS and ignore any saved tester override.
    static func serverURL(brand: Brand, isTesterBuild: Bool = BuildEnvironment.isTesterBuild) -> URL? {
        if isTesterBuild, let saved = ServerSetting.saved,
           let url = ServerURLPolicy.validatedServerURL(saved, allowLocalHTTP: true) {
            return url
        }
        guard isTesterBuild else {
            return ServerURLPolicy.validatedServerURL(brand.server.release, allowLocalHTTP: false)
        }
        #if DEBUG
        let allowLocalHTTP = true
        #else
        let allowLocalHTTP = false
        #endif
        return ServerURLPolicy.validatedServerURL(brand.serverURL, allowLocalHTTP: allowLocalHTTP)
    }

    /// The company slug: a tester's saved setting (Debug or TestFlight only), else the brand's.
    static func slug(brand: Brand, isTesterBuild: Bool = BuildEnvironment.isTesterBuild) -> String {
        if isTesterBuild, let saved = ServerSetting.savedSlug, !saved.isEmpty { return saved }
        return brand.slug
    }

    static func makeStore() -> HomeownerStore {
        let brand = Brand.current
        #if DEBUG
        let options = HomeownerDebug.Options(arguments: ProcessInfo.processInfo.arguments)
        if isRunningTests || options.fake { return HomeownerDebug.makeFakeStore(options, brand: brand) }
        if let server = options.server, let url = ServerURLPolicy.validatedServerURL(server, allowLocalHTTP: true) {
            let store = makeLive(url: url, brand: brand, features: options.features, switchable: true)
            store.debugCaptureFolder = options.captureDir.map { URL(fileURLWithPath: $0, isDirectory: true) }
            if options.e2e {
                let address = options.e2eAddress, services = options.e2eServices, pause = options.e2ePause
                store.debugAfterLaunch = { store in await HomeownerE2E.run(store: store, address: address, services: services, pause: pause) }
            }
            if let go = options.go, let step = HomeownerStep(rawValue: go) { store.debugGo = step }
            return store
        }
        #endif
        // A build with no server address cannot work: point at an address that fails plainly ("couldn't reach WinChoice")
        let url = serverURL(brand: brand) ?? URL(string: "https://invalid.winchoice.example")!
        return makeLive(url: url, brand: brand, features: .contract, switchable: BuildEnvironment.isTesterBuild)
    }

    static func makeAPI(url: URL, slug: String, features: HomeownerFeatures = .contract, switchable: Bool) -> HomeownerAPI {
        let live = LiveHomeownerAPI(baseURL: url, slug: slug, features: features)
        return switchable ? ServerSwitchAPI(live) : live
    }

    private static func makeLive(url: URL, brand: Brand, features: HomeownerFeatures, switchable: Bool = false) -> HomeownerStore {
        let api = makeAPI(url: url, slug: slug(brand: brand), features: features, switchable: switchable && BuildEnvironment.isTesterBuild)
        return HomeownerStore(api: api, vault: KeychainSessionVault(), progressStore: DefaultsProgressStore(), outboxDirectory: outboxDirectory(),
                              brand: brand, capabilities: DeviceCaps.measureCapabilities)
    }
}
