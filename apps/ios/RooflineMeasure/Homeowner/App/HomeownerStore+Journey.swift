import Foundation
import os
import RooflineCore
import SwiftUI

private let journeyLogger = Logger(subsystem: "com.premjeetech.winchoice", category: "Journey")

// The journey's actions: pick services, confirm the address, the contact form, the visit. Every call to the server in
// the app goes through the store, so each screen only says what the homeowner did.

extension HomeownerStore {
    // MARK: Welcome (01)

    /// Welcome -> Measure: straight to the address (WinChoice measures windows only).
    func startMeasuring() {
        selectedServices = [.windows]
        push(.address)
        if !companyLoaded { Task { await loadCompany() } }
    }

    // MARK: Tester server

    /// The tester saved a new server or company: the live client switches at once. A request made for another company is dropped.
    func applyServerSettings() async {
        guard let live = api as? ServerSwitchAPI else { return }
        let brand = self.brand
        guard let url = AppEnvironment.serverURL(brand: brand) else { return }
        let slug = AppEnvironment.slug(brand: brand)
        live.swap(baseURL: url, slug: slug)
        if let s = session, s.slug != slug { forgetRequest(message: "Switched to another company. Start a new request.") }
        addressError = nil
        await loadCompany()
    }

    /// Windows kept on the phone from a request the server forgot join the new one (sent again from the photo up).
    func adoptKeptWindows(into s: HomeownerSession) async {
        let items = await outbox.items
        let olds = Set(items.map { $0.measurementId }).subtracting([s.requestId])
        var moved = 0
        for old in olds {
            moved += (try? await outbox.reassign(from: old, to: s.requestId, address: s.address)) ?? 0
            _ = try? await scanOutbox.reassign(from: old, to: s.requestId)
        }
        pendingDisk.adopt(into: s.requestId)
        guard moved > 0 || pendingDisk.load(requestId: s.requestId) != nil else { return }
        for item in await outbox.items where item.measurementId == s.requestId { _ = addRoom(item.window.room ?? "") }
        outboxItems = await outbox.items
        if !serverCallbackOnly { Task { await outbox.syncAll() } }
    }

    // MARK: Address (02)

    /// The address can always be changed. A new address (or a different choice of services) starts a new request; the only
    /// thing that needs a yes first is dropping windows already measured at the old address.
    var addressLocked: Bool { false }

    /// The request in hand is for exactly this address and these services, so going forward reuses it.
    private func sessionMatches(_ text: String) -> Bool {
        guard let s = session else { return false }
        return s.address.caseInsensitiveCompare(text) == .orderedSame
    }

    /// The homeowner said yes to starting over at a new address (their measured windows stay with the old one).
    func confirmAddressChange() async {
        pendingAddressChange = nil
        await confirmAddress(startOver: true)
    }

    func confirmAddress(startOver: Bool = false) async {
        guard !creating else { return }
        let text = (addressPlace?.oneLine ?? addressText).trimmingCharacters(in: .whitespaces)
        guard text.count >= 5 else {
            addressError = "Please enter your street address."
            return
        }
        // The same address and services again (back, then forward): carry on with the request in hand
        if sessionMatches(text) {
            push(.results)
            return
        }
        // A new address after windows were measured: ask first, they belong to the old address
        if session != nil && windowCount > 0 && !startOver {
            pendingAddressChange = text
            return
        }
        creating = true
        addressError = nil
        defer { creating = false }
        do {
            let created = try await api.createRequest(address: text, services: [.windows])
            let saved = HomeownerSession(
                requestId: created.requestId, token: created.token, slug: AppEnvironment.slug(brand: brand),
                address: created.home.address.isEmpty ? text : created.home.address,
                services: [.windows], createdAt: now(), expiresAt: created.expiresAt
            )
            do {
                try vault.save(saved)
            } catch {
                // Without the token the request cannot be reopened later: say so, but let them carry on this once
                notice = Notice(text: "Your phone wouldn't save this request for later. You can still finish it now.", kind: .info)
            }
            if let old = session, old.requestId != saved.requestId {
                progressStore.clear(requestId: old.requestId)
                Task { try? await outbox.removeAll(measurementId: old.requestId); try? await scanOutbox.removeAll(measurementId: old.requestId) }
            }
            setSession(saved)
            view = nil
            home = created.home
            estimate = created.estimate
            serverCallbackOnly = (created.status == .callback)
            callbackReason = nil
            requestStatus = .ready
            progress = HomeownerProgress()
            progress.serverCallbackOnly = serverCallbackOnly
            await adoptKeptWindows(into: saved)
            status = nil
            slots = nil
            // The name and phone stay filled in: it is the same person, only the house changed
            progress.perimeterFt = created.home.outline.flatMap { HomeFootprint.perimeterFeet($0) }
            // Address input in WinChoice is for marketing/lead context: always continue to measuring, design, and requesting a call.
            push(.results)
            saveProgress()
        } catch let e as HomeownerAPIError {
            addressError = e.message
        } catch {
            addressError = LiveHomeownerAPI.offlineMessage
        }
    }

    // MARK: Results (03) and the call-back branch (03b)

    func continueFromResults() {
        push(HomeownerFlow.afterResults)
    }

    /// 03b: the phone number goes on to the contact form, which the server needs before anyone can call.
    func continueFromCallback(phone: String) {
        contactDraft.phone = phone
        push(.contact)
    }

    // MARK: Contact (12)

    var consent: HomeownerConsent? { company.consent }

    func prepareContact() async {
        if company.consent == nil { await loadCompany() }
    }

    func clearContactError(_ field: ContactField) {
        contactErrors[field] = nil
        contactError = nil
    }

    func submitContact() async {
        guard let s = session, !sendingContact else { return }
        var draft = contactDraft
        guard let consent = company.consent else {
            contactError = "We couldn't load our consent wording. Check your connection and try again."
            await loadCompany()
            return
        }
        draft.consentVersion = consent.version
        contactErrors = ContactValidation.errors(draft)
        guard contactErrors.isEmpty else {
            Haptics.warning()
            return
        }
        sendingContact = true
        contactError = nil
        defer { sendingContact = false }
        // The windows go first when the server accepts them; older callback-only servers still accept the contact + call request.
        if !serverCallbackOnly {
            if await unsentWindowsMessage(requestId: s.requestId) != nil || !progress.pendingStyles.isEmpty {
                await syncWindows()
                guard session != nil else { return }   // the server no longer knew the request: refresh() has said so and kept the windows
                if let blocked = await unsentWindowsMessage(requestId: s.requestId) {
                    Haptics.warning()
                    contactError = blocked
                    return
                }
            }
        }
        do {
            // What the homeowner customized reaches the CRM with the lead: the looks go first (the lead's summary lists them)
            if !serverCallbackOnly {
                guard await sendLooks() else {
                    contactError = LiveHomeownerAPI.offlineMessage
                    return
                }
            }
            var v = try await api.fileContact(s, contact: ContactValidation.prepared(draft))
            accept(v)
            // The interest form is the end of the journey: WinChoice calls (no visit time is asked for)
            v = try await api.book(s, choice: .callMe(bestTime: bestTime))
            accept(v)
            Haptics.success()
            root = .callbackSent
            path = []
            noteStep(.callbackSent)
        } catch let e as HomeownerAPIError {
            if e.isConsentChanged {
                await loadCompany()
                contactError = e.message
            } else if let f = e.field, let field = Self.contactField(f) {
                contactErrors[field] = e.message
            } else if e.isUnauthorized || e.isGone {
                // The request is gone, the measured windows are not: they stay on the phone and move to the new request
                forgetRequest(message: e.message, keepWindows: true)
            } else {
                contactError = e.message
            }
        } catch {
            contactError = LiveHomeownerAPI.offlineMessage
        }
    }

    /// Why the request cannot be filed yet, when a window of it has not reached the server (after a sync just tried): a window the server
    /// refused needs Retry (or to be measured again); one still waiting needs a connection. Windows held for their style wait on the
    /// person and are not counted here. Nil when every window is sent.
    func unsentWindowsMessage(requestId: String) async -> String? {
        let items = await outbox.items.filter { $0.measurementId == requestId && $0.state != .done && !$0.isHeld }
        guard !items.isEmpty else { return nil }
        if items.contains(where: { $0.state == .failed }) {
            let n = items.filter { $0.state == .failed }.count
            return n == 1 ? "One of your windows couldn't be sent. Go back to your windows, tap Retry on it (or measure it again), then send your request."
                          : "\(n) of your windows couldn't be sent. Go back to your windows, tap Retry on each (or measure them again), then send your request."
        }
        return "Your windows haven't all reached \(brand.name) yet. Check your connection and try again in a moment."
    }

    static func contactField(_ name: String) -> ContactField? {
        switch name {
        case "contactConsent", "consent", "textConsent": return .consent
        default: return ContactField(rawValue: name)
        }
    }

    // MARK: Visit (13, 14)

    /// The visit times, grouped by day in the company's time zone.
    var visitDays: [VisitTimes.Day] {
        VisitTimes.days(slots?.slots ?? [], timeZone: timeZone)
    }

    func loadSlots() async {
        guard let s = session else { return }
        loadingSlots = true
        bookError = nil
        defer { loadingSlots = false }
        do {
            slots = try await api.slots(s)
            if let picked = pickedSlot, slots?.slots.contains(where: { $0.start == picked.start }) != true { pickedSlot = nil }
            if pickedSlot == nil { pickedSlot = slots?.slots.first }
        } catch let e as HomeownerAPIError {
            bookError = e.message
        } catch {
            bookError = LiveHomeownerAPI.offlineMessage
        }
    }

    func bookPicked() async {
        guard let s = session, let slot = pickedSlot, !booking else { return }
        booking = true
        bookError = nil
        defer { booking = false }
        do {
            let v = try await api.book(s, choice: .slot(slot))
            accept(v)
            Haptics.success()
            root = .booked
            path = []
            noteStep(.booked)
            await loadStatus()
        } catch let e as HomeownerAPIError {
            if e.isSlotTaken {
                // Fetch the times again (it clears the message), then say what happened: the picked time is gone
                await loadSlots()
            }
            bookError = e.message
        } catch {
            bookError = LiveHomeownerAPI.offlineMessage
        }
    }

    /// "Call me to pick a time".
    func askForCall() async {
        guard let s = session, !booking else { return }
        booking = true
        bookError = nil
        defer { booking = false }
        do {
            let v = try await api.book(s, choice: .callMe(bestTime: bestTime))
            accept(v)
            Haptics.success()
            root = .callbackSent
            path = []
            noteStep(.callbackSent)
        } catch let e as HomeownerAPIError {
            bookError = e.message
        } catch {
            bookError = LiveHomeownerAPI.offlineMessage
        }
    }

    func loadStatus() async {
        guard let s = session else { return }
        loadingStatus = true
        statusError = nil
        defer { loadingStatus = false }
        do {
            let st = try await api.status(s)
            status = st
            offline = false
            statusError = nil
        } catch let e as HomeownerAPIError {
            if e.isNetwork {
                offline = true
                statusError = e.message
            } else {
                statusError = e.message
            }
            journeyLogger.warning("loadStatus failed with API status \(e.status ?? -1, privacy: .public) code=\(e.code ?? "none", privacy: .public)")
        } catch {
            offline = true
            statusError = LiveHomeownerAPI.offlineMessage
            journeyLogger.warning("loadStatus failed due to connectivity error")
        }
    }

    func showStatus() {
        root = .status
        path = []
        noteStep(.status)
        Task { await loadStatus() }
    }

    // MARK: What the screens say

    /// The booking's start as a date, when a visit is booked.
    var visitStart: Date? { view?.booking?.slotStart.flatMap(VisitTimes.parse) }
    var visitEnd: Date? { view?.booking?.slotEnd.flatMap(VisitTimes.parse) }

    /// The rep's first name, once one is on the visit.
    var repName: String? { status?.rep?.name ?? view?.status?.rep?.name }

    var quoteTotalForSelectedTier: Double? { quote?.tier(selectedTier)?.total }
}

/// The home outline's length around, in feet, from its ring of longitude/latitude points ("about 128 ft of outside wall").
enum HomeFootprint {
    static func perimeterFeet(_ outline: HomeownerOutline) -> Int? {
        let pts = outline.points
        guard pts.count >= 3 else { return nil }
        var metres = 0.0
        for i in 0..<pts.count {
            let a = pts[i], b = pts[(i + 1) % pts.count]
            metres += distance(a, b)
        }
        let feet = metres * 3.28084
        // To the nearest 5 ft: "about" means it
        return Int((feet / 5).rounded() * 5)
    }

    private static func distance(_ a: (lon: Double, lat: Double), _ b: (lon: Double, lat: Double)) -> Double {
        let r = 6_371_000.0
        let dLat = (b.lat - a.lat) * .pi / 180
        let dLon = (b.lon - a.lon) * .pi / 180
        let lat1 = a.lat * .pi / 180, lat2 = b.lat * .pi / 180
        let h = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * r * asin(min(1, h.squareRoot()))
    }
}
