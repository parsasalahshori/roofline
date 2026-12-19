import AVFoundation
import RooflineCore
import SwiftUI
import UIKit

/// "Photo with a bank card" (ios-hw-07c): put a card flat on the glass, take one photo, tap the card's four corners (it is a
/// ruler of known size), tap the window frame's four corners, see the size. Works on any iPhone. The photo is kept upright
/// and the corners are in its pixels; the server recomputes the size from the same data.
struct CardPhotoFlow: View {
    @Environment(HomeownerStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let session: MeasureSession

    enum Step { case intro, card, window }

    @State private var step = Step.intro
    @State private var photo: PreparedPhoto?
    @State private var cardPoints: [CGPoint] = []
    @State private var windowPoints: [CGPoint] = []
    @State private var showCamera = false
    @State private var cameraDenied = false
    @State private var cameraRestricted = false
    @State private var cameraNote: String?
    @State private var showHowTo = false
    /// The card's (window's) corners on the photo are the ones the phone found, not the person's taps: the screen says so and the person
    /// drags any that is off. Both go false when the person starts over or retakes the photo.
    @State private var cardFound = false
    @State private var windowFound = false
    /// Which photo the phone is looking at: a look that finishes after the photo was retaken is thrown away.
    @State private var lookToken = 0

    var body: some View {
        Group {
            switch step {
            case .intro: intro
            case .card, .window: if let photo = photo { tapping(photo) } else { intro }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image, metadata in
                showCamera = false
                if let image = image { use(image, metadata: metadata) }
            }
            .ignoresSafeArea()
        }
        .onAppear { seedForDebug() }
    }

    // MARK: Intro

    private var intro: some View {
        NavigationStack {
            List {
                if !typeSize.isAccessibilitySize {
                    Section {
                        CardPlacementDiagram()
                            .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
                    }
                }
                Section {
                    CardTip(icon: .card, title: "1. Tape or hold a bank card flat on the glass", detail: "In the middle of the window or flat against the inner trim, the whole card in view, no glare.")
                    CardTip(icon: .back, title: "2. Stand about 4 feet back, level with the window", detail: "Hold your iPhone straight in front of the window (not at a steep angle) using the main 1× lens.")
                    CardTip(icon: .light, title: "3. Tap the card's 4 corners, then the window's 4 corners", detail: "Use Zoom to card or the 4× magnifier to hit each corner tip accurately.")
                } header: {
                    Text("One photo of the whole window, with a card on the glass.").font(.subheadline).foregroundStyle(Theme.ink2).textCase(nil)
                        .padding(.bottom, 4)
                }
                if cameraDenied || cameraRestricted || cameraNote != nil {
                    Section {
                        if cameraDenied {
                            VStack(alignment: .leading, spacing: 8) {
                                notice(icon: .camera, "Camera access is off. Turn it on in Settings, then come back.", warn: true)
                                Button("Open Settings") {
                                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.regular)
                                .tint(Theme.ink)
                                .frame(minHeight: Theme.minTap, alignment: .leading)
                            }
                        }
                        if cameraRestricted {
                            notice(icon: .camera, CameraAccess.restrictedText, warn: true)
                        }
                        if let note = cameraNote { notice(icon: .info, note, warn: false) }
                    }
                }
                if typeSize.isAccessibilitySize {
                    Section { WCScrollFooter() }
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            .listStyle(.insetGrouped)
            .wcFooter {
                WCPrimaryButton(title: "Take the photo", icon: .camera, iconLeading: true) { Task { await openCamera() } }
                #if DEBUG
                if !DeviceCaps.cameraAvailable { WCSecondaryButton(title: "Use the sample photo (debug)") { useSample() } }
                #endif
            }
            .navigationTitle("Photo with a bank card")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { store.measureSession = nil } label: { Image(systemName: WCIcon.close.symbol) }
                        .accessibilityLabel("Close")
                }
            }
        }
    }

    private func notice(icon: WCIcon, _ text: String, warn: Bool) -> some View {
        Label {
            Text(text).font(.subheadline).foregroundStyle(Theme.ink)
        } icon: {
            Image(systemName: icon.symbol).foregroundStyle(warn ? Theme.warn : Theme.ink2)
        }
    }

    private func openCamera() async {
        cameraDenied = false
        cameraRestricted = false
        cameraNote = nil
        guard DeviceCaps.cameraAvailable else {
            cameraNote = "This device has no camera. Open \(store.brand.name) on your iPhone to take the photo."
            return
        }
        switch await CameraAccess.request() {
        case .allowed: showCamera = true
        case .denied: cameraDenied = true
        case .restricted: cameraRestricted = true
        }
    }

    private func use(_ image: UIImage, metadata: [AnyHashable: Any]?) {
        guard let p = PhotoPreparation.prepare(image, metadata: metadata) else {
            cameraNote = "That photo couldn't be prepared. Please take it again."
            return
        }
        photo = p
        cardPoints = []
        windowPoints = []
        step = .card
        look(for: p)
        // The first card photo ever: the steps again, before the tapping
        if !HowToSeen.isSeen("card") { showHowTo = true }
    }

    // MARK: Finding the corners

    /// While the person reads the first screen, Apple Vision looks for the card and the window in the photo (off the main thread, a
    /// fraction of a second). What it finds with good confidence is put on the photo for the person to check; nothing found means
    /// nothing changes: the person taps, as always.
    private func look(for p: PreparedPhoto) {
        lookToken += 1
        let token = lookToken
        cardFound = false
        windowFound = false
        Task {
            let found = await Task.detached(priority: .userInitiated) { () -> AutoCornerProposal in
                guard let cg = p.image.cgImage else { return AutoCornerProposal() }
                return WindowRectangleDetector.propose(in: cg)
            }.value
            guard token == lookToken, photo != nil else { return }
            adopt(found)
        }
    }

    /// Puts the found corners on the photo, unless the person has already started tapping them.
    private func adopt(_ found: AutoCornerProposal) {
        guard let photo = photo else { return }
        let proposal = Self.checked(found, widthPx: Double(photo.widthPx), heightPx: Double(photo.heightPx))
        if cardPoints.isEmpty, let taps = proposal.cardTaps {
            cardPoints = taps.map { CGPoint(x: $0.x, y: $0.y) }
            cardFound = true
        }
        if windowPoints.isEmpty, let window = proposal.window {
            windowPoints = window.corners.map { CGPoint(x: $0.x, y: $0.y) }
            windowFound = true
        }
        #if DEBUG
        if store.debugCardSeed?.thenWindow == true { step = .window }
        #endif
    }

    /// What the screens may put on the photo: corners clamped onto it, and a card and window that the server would refuse together
    /// (`CardSizing.problem`) are not proposed at all (the person taps them).
    static func checked(_ found: AutoCornerProposal, widthPx: Double, heightPx: Double) -> AutoCornerProposal {
        func clamp(_ p: PickedQuad) -> PickedQuad {
            PickedQuad(corners: p.corners.map { Vec2(min(max($0.x, 0), widthPx), min(max($0.y, 0), heightPx)) }, confidence: p.confidence)
        }
        var out = AutoCornerProposal(window: found.window.map(clamp), card: found.card.map(clamp))
        if let taps = out.cardTaps, let card = CardSizing.cardCornersForAPI(taps), let w = out.window, let window = CardSizing.orderedQuad(w.corners) {
            if CardSizing.problem(cardCorners: card, windowCorners: window, imageWidthPx: widthPx, imageHeightPx: heightPx) != nil { out = AutoCornerProposal() }
        } else if out.window != nil, out.card != nil {
            out = AutoCornerProposal()
        }
        return out
    }

    // MARK: Tapping

    private func tapping(_ photo: PreparedPhoto) -> some View {
        let onCard = step == .card
        let points = onCard ? $cardPoints : $windowPoints
        let count = onCard ? cardPoints.count : windowPoints.count
        return VStack(spacing: 10) {
            topBar(onCard: onCard)
            instruction(onCard: onCard)
            PhotoTapView(photo: photo, points: points, reference: onCard ? [] : cardPoints, focus: debugFocus(onCard: onCard), startZoom: debugFocus(onCard: onCard) == nil ? 1 : 5,
                         proposed: onCard ? cardFound : windowFound,
                         zoomTarget: onCard ? cardZoomTarget : nil,
                         zoomTargetLabel: "Zoom to card")
                .id(onCard)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            statusPanel(onCard: onCard, count: count)
            buttons(onCard: onCard, count: count)
        }
        .padding(.horizontal, 12)
        .background(Color.black.ignoresSafeArea())
        .overlay {
            if showHowTo { CardHowTo { HowToSeen.markSeen("card"); showHowTo = false } }
        }
        .environment(\.colorScheme, .dark)
        // The photo needs the room: the controls around it stop at the largest ordinary text size
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    /// A debug seed opens the card step zoomed in on the card (the real photo starts with the whole photo in view).
    private func debugFocus(onCard: Bool) -> CGPoint? {
        #if DEBUG
        guard onCard, store.debugCardSeed != nil, photo != nil else { return nil }
        let c = SampleScene.cardCorners
        return CGPoint(x: c.map { $0.x }.reduce(0, +) / 4, y: c.map { $0.y }.reduce(0, +) / 4)
        #else
        return nil
        #endif
    }

    private func topBar(onCard: Bool) -> some View {
        HStack(spacing: 10) {
            Button {
                if onCard { step = .intro } else { step = .card }
            } label: {
                Image(systemName: WCIcon.chevLeft.symbol).font(.body.weight(.semibold)).foregroundStyle(.white).hudCircle()
            }
            .accessibilityLabel("Back")
            Text(onCard ? "Step 1 of 2 · the card" : "Step 2 of 2 · the window")
                .font(.headline).monospacedDigit().foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: Theme.minTap)
                .hudCapsule()
            Button { store.measureSession = nil } label: {
                Image(systemName: WCIcon.close.symbol).font(.body.weight(.semibold)).foregroundStyle(.white).hudCircle()
            }
            .accessibilityLabel("Close")
        }
        .padding(.top, 8)
    }

    private func instruction(onCard: Bool) -> some View {
        HStack(spacing: 14) {
            if onCard { BankCardGlyph(width: 44) } else { Image(systemName: WCIcon.win.symbol).font(.title).foregroundStyle(Theme.tape).frame(width: 44) }
            Text(instructionText(onCard: onCard)).font(.subheadline).foregroundStyle(Color.white.opacity(0.95)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            HowButton { showHowTo = true }
        }
        .padding(14)
        .hudPanel(cornerRadius: 18)
    }

    private func instructionText(onCard: Bool) -> AttributedString {
        if onCard ? cardFound : windowFound {
            // The phone found it: the person only checks
            var found = AttributedString(onCard ? "We found your card. " : "We found your window. ")
            found.inlinePresentationIntent = .stronglyEmphasized
            return found + AttributedString("Drag a corner if it's off.")
        }
        var lead = AttributedString(onCard ? "Tap the 4 corners of the card. " : "Tap the 4 corners of the window frame. ")
        lead.inlinePresentationIntent = .stronglyEmphasized
        let rest = onCard ? "Every bank card is the same size (85.60 × 53.98 mm), so it works as a ruler. Tap the very tip of each rounded corner; drag a dot to adjust."
                          : "The inside of the frame, not the trim. Drag a dot to adjust."
        return lead + AttributedString(rest)
    }

    private var cardZoomTarget: CGPoint? {
        guard !cardPoints.isEmpty else { return nil }
        let n = CGFloat(cardPoints.count)
        return CGPoint(x: cardPoints.reduce(0) { $0 + $1.x } / n, y: cardPoints.reduce(0) { $0 + $1.y } / n)
    }

    private func retakeFromPhoto() {
        photo = nil
        lookToken += 1
        cardPoints = []
        windowPoints = []
        cardFound = false
        windowFound = false
        step = .intro
    }

    private func statusPanel(onCard: Bool, count: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(Self.counter(onCard: onCard, count: count)).font(.title3.weight(.bold)).monospacedDigit().foregroundStyle(.white)
                Spacer()
                if onCard, count == 4, let cal = cardCalibrationAssessment {
                    calibrationBadge(tier: cal.tier)
                } else if !onCard, count == 4, problem == nil, let full = fullCardAssessment {
                    calibrationBadge(tier: full.tier)
                }
            }
            if onCard {
                if count == 4, let cal = cardCalibrationAssessment {
                    if let hint = cal.primaryHint {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: WCIcon.alert.symbol).font(.subheadline.weight(.semibold))
                                .foregroundStyle(cal.isPlausible ? Theme.tape : Color.orange)
                            Text(hint).font(.subheadline).foregroundStyle(Color.white.opacity(0.95)).fixedSize(horizontal: false, vertical: true)
                        }
                    } else {
                        Text(windowFound ? "Card locked cleanly. Next, check the window corners we found." : "Card locked cleanly. Next, tap the 4 corners of the window frame.")
                            .font(.subheadline).foregroundStyle(Color.white.opacity(0.88)).fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    Text(count < 4 ? "Next, tap the 4 corners of the window frame. Then we show the size."
                         : (windowFound ? "Good. Next, check the window we found." : "Good. Next, tap the 4 corners of the window frame."))
                        .font(.subheadline).foregroundStyle(Color.white.opacity(0.88)).fixedSize(horizontal: false, vertical: true)
                }
            } else if count == 4 {
                sizeLine
            } else {
                Text("Then we show the size.").font(.subheadline).foregroundStyle(Color.white.opacity(0.88))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .hudPanel(cornerRadius: 18)
        .accessibilityElement(children: .combine)
    }

    private func calibrationBadge(tier: MeasurementConfidenceTier) -> some View {
        let color: Color = tier == .high ? .green : (tier == .medium ? .white : (tier == .low ? Theme.tape : .orange))
        return Text(tier.shortLabel)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Color.white.opacity(0.14), in: Capsule())
    }

    /// "Card corner 2 of 4": the corner to tap next (the count of the ones set, plus one), then "4 corners set".
    static func counter(onCard: Bool, count: Int) -> String {
        let what = onCard ? "Card" : "Window"
        return count >= 4 ? "\(what): 4 corners set" : "\(what) corner \(count + 1) of 4"
    }

    /// The live size from the card, in the app's own words; a number the phone is wildly unsure of is not printed.
    @ViewBuilder private var sizeLine: some View {
        if let p = preview, p.isShowable {
            VStack(alignment: .leading, spacing: 4) {
                Text(SizeFormat.pair(p.widthIn, p.heightIn, size: 24, weight: .bold, color: .white, unit: true))
                    .accessibilityLabel(SizeWording.spokenSize(widthIn: p.widthIn, heightIn: p.heightIn))
                Text(p.needsCheck ? "\(SizeWording.plusMinus(p.uncertaintyIn ?? 1))." : "Accurate to \(SizeWording.accuracy(p.uncertaintyIn ?? 0.25)).")
                    .font(.footnote).foregroundStyle(Color.white.opacity(0.88)).fixedSize(horizontal: false, vertical: true)
                if let hint = fullCardAssessment?.primaryHint, fullCardAssessment?.needsAttention == true {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: WCIcon.alert.symbol).font(.footnote.weight(.semibold))
                            .foregroundStyle(fullCardAssessment?.isPlausible == false ? Color.orange : Theme.tape)
                        Text(hint).font(.footnote.weight(.medium)).foregroundStyle(Color.white.opacity(0.95)).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 2)
                }
            }
        } else if let problem = problem {
            // The server would refuse this photo: its sentence says what to change, and "Use this size" waits
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: WCIcon.alert.symbol).font(.title3).foregroundStyle(Theme.tape)
                Text(problem).font(.subheadline).foregroundStyle(Color.white.opacity(0.95)).fixedSize(horizontal: false, vertical: true)
            }
        } else {
            Text(fullCardAssessment?.primaryHint ?? preview?.reasons.first ?? "The size comes after we upload your photo.")
                .font(.subheadline).foregroundStyle(Color.white.opacity(0.9)).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var cardCalibrationAssessment: MeasurementAssessment? {
        guard let photo = photo, cardPoints.count == 4 else { return nil }
        return WindowMeasurementQuality.assessCardCalibration(
            cardCorners: cardPoints.map(vec),
            imageWidthPx: Double(photo.widthPx),
            imageHeightPx: Double(photo.heightPx)
        )
    }

    private var fullCardSize: CardSize? {
        guard let photo = photo, problem == nil, let c = ordered else { return nil }
        return CardSizing.size(cardCorners: c.card, windowCorners: c.window, imageWidthPx: Double(photo.widthPx), imageHeightPx: Double(photo.heightPx), focal35mm: photo.focal35mm)
    }

    private var fullCardAssessment: MeasurementAssessment? {
        guard let photo = photo, cardPoints.count == 4, windowPoints.count == 4 else { return nil }
        let c = ordered
        return WindowMeasurementQuality.assessCardPhoto(
            cardCorners: c?.card ?? cardPoints.map(vec),
            windowCorners: c?.window ?? windowPoints.map(vec),
            imageWidthPx: Double(photo.widthPx),
            imageHeightPx: Double(photo.heightPx),
            cardSize: fullCardSize
        )
    }

    /// The corners as the server wants them: the card from its first long edge, the window as TL, TR, BR, BL. Nil until both are
    /// placed, or when the taps are not a four-sided shape.
    private var ordered: (card: [Vec2], window: [Vec2])? {
        guard cardPoints.count == 4, windowPoints.count == 4,
              let card = CardSizing.cardCornersForAPI(cardPoints.map(vec)),
              let window = CardSizing.orderedQuad(windowPoints.map(vec)) else { return nil }
        return (card, window)
    }

    /// Why the server would refuse this photo, in its own sentence (a card too small to tap, bigger than the window, a corner
    /// off the photo, corners that cross); nil when it would take it. The same check runs here so the homeowner fixes it now.
    private var problem: String? {
        guard let photo = photo, cardPoints.count == 4, windowPoints.count == 4 else { return nil }
        let corners = ordered
        return CardSizing.problem(cardCorners: corners?.card ?? cardPoints.map(vec), windowCorners: corners?.window ?? windowPoints.map(vec),
                                  imageWidthPx: Double(photo.widthPx), imageHeightPx: Double(photo.heightPx))
    }

    private var preview: WindowPreview? {
        guard let size = fullCardSize else { return nil }
        return WindowPreview(widthIn: size.widthIn, heightIn: size.heightIn, uncertaintyIn: max(size.uncertaintyWidthIn, size.uncertaintyHeightIn), needsCheck: size.quality == .check, reasons: size.reasons)
    }

    private func vec(_ p: CGPoint) -> Vec2 { Vec2(Double(p.x), Double(p.y)) }

    private func buttons(onCard: Bool, count: Int) -> some View {
        let canAdvanceFromCard = count == 4 && cardCalibrationAssessment?.tier != .implausible
        return VStack(spacing: 6) {
            HStack(spacing: 12) {
                Button {
                    if onCard {
                        retakeFromPhoto()
                    } else {
                        windowPoints = []
                        windowFound = false
                    }
                } label: {
                    Text(onCard ? "Retake" : "Start over").fontWeight(.semibold).frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
                .tint(.white)
                Button {
                    if onCard { step = .window } else { finish() }
                } label: {
                    Text(onCard ? "Next: window corners" : "Use this size").fontWeight(.semibold).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .tint(Theme.buttonFill)
                .disabled(onCard ? !canAdvanceFromCard : (count != 4 || problem != nil))
            }
            if !onCard, (problem != nil || fullCardAssessment?.needsAttention == true) {
                HStack(spacing: 18) {
                    Button("Adjust card") { step = .card }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.tape)
                        .frame(minHeight: Theme.minTap)
                    Button("Retake photo") { retakeFromPhoto() }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(minHeight: Theme.minTap)
                }
            }
        }
        .padding(.bottom, 8)
    }

    /// Four corners on the card and four on the frame: the photo, the corners in it, and the card's, go to the label sheet.
    private func finish() {
        guard let photo = photo, problem == nil, let c = ordered else { return }
        store.capture(scale: .card(CardScale(cardCorners: c.card)), corners: c.window, jpeg: photo.jpeg, widthPx: photo.widthPx, heightPx: photo.heightPx, focal35mm: photo.focal35mm, in: session)
    }

    // MARK: Debug

    private func seedForDebug() {
        #if DEBUG
        guard let seed = store.debugCardSeed, photo == nil else { return }
        useSample()
        if seed.auto {
            // No corners seeded: the phone looks for them on the drawn photo
            if let p = photo { look(for: p) }
            step = .card
            return
        }
        cardPoints = Array(SampleScene.cardCorners.prefix(seed.cardCount))
        let frame = SampleScene.frameCorners
        let inside = CGPoint(x: (frame[0].x + frame[1].x + frame[2].x) / 3, y: (frame[0].y + frame[1].y + frame[2].y) / 3)
        windowPoints = seed.dart ? [frame[0], frame[1], frame[2], inside] : Array(frame.prefix(seed.windowCount))
        step = seed.step
        #endif
    }

    #if DEBUG
    private func useSample() {
        guard let p = PhotoPreparation.prepare(SampleScene.render(withCard: true)) else { return }
        photo = p
        cardPoints = []
        windowPoints = []
        step = .card
    }
    #endif
}

/// Visual alignment guide showing where to place the bank card on the window glass.
private struct CardPlacementDiagram: View {
    var body: some View {
        HStack(spacing: 16) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(Theme.ink, lineWidth: 2)
                    .frame(width: 72, height: 92)
                RoundedRectangle(cornerRadius: 4, style: .continuous)
                    .strokeBorder(Theme.ink2, lineWidth: 1)
                    .frame(width: 58, height: 78)
                Path { p in
                    p.move(to: CGPoint(x: 7, y: 46))
                    p.addLine(to: CGPoint(x: 65, y: 46))
                }
                .stroke(Theme.ink2.opacity(0.6), lineWidth: 1)
                BankCardGlyph(width: 24)
                    .overlay(
                        RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                            .strokeBorder(Theme.tape, lineWidth: 1.5)
                    )
                    .offset(y: 12)
            }
            .frame(width: 78, height: 96)
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 4) {
                Text("Best photo placement")
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                Text("Flat card on the glass or inner trim, all 4 window corners inside the frame, and phone held level about 4 feet away.")
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

private struct CardTip: View {
    enum Icon { case card, back, light }
    let icon: Icon
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Group {
                switch icon {
                case .card: BankCardGlyph(width: 32)
                case .back: Image(systemName: WCIcon.ruler.symbol).font(.title2).foregroundStyle(Theme.ink)
                case .light: Image(systemName: WCIcon.target.symbol).font(.title2).foregroundStyle(Theme.ink)
                }
            }
            .frame(width: 48, height: 48)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline).foregroundStyle(Theme.ink)
                Text(detail).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

/// The system camera (one photo). The photo comes back as the camera wrote it; PhotoPreparation turns it upright.
struct CameraPicker: UIViewControllerRepresentable {
    let onFinish: (UIImage?, [AnyHashable: Any]?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.allowsEditing = false
        // A flash on the glass makes a glare spot over the card and the frame
        picker.cameraFlashMode = .off
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onFinish: onFinish) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onFinish: (UIImage?, [AnyHashable: Any]?) -> Void
        init(onFinish: @escaping (UIImage?, [AnyHashable: Any]?) -> Void) { self.onFinish = onFinish }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onFinish(info[.originalImage] as? UIImage, info[.mediaMetadata] as? [AnyHashable: Any])
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onFinish(nil, nil)
        }
    }
}

/// The card photo's how-to (first time, and from "How?").
struct CardHowTo: View {
    static let steps = ["Tape or hold a bank card flat on the glass.", "Stand about 4 feet back and take one photo.", "Tap the card's 4 corners, then the window's 4 corners."]
    let onDone: () -> Void

    var body: some View {
        HowToOverlay(title: "Photo with a bank card", steps: Self.steps, art: .corners, onDone: onDone)
    }
}
