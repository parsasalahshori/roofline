import Foundation

/// Homeowner-facing confidence tier for a measured window.
public enum MeasurementConfidenceTier: String, Codable, Equatable, Sendable {
    case high
    case medium
    case low
    case implausible

    public var label: String {
        switch self {
        case .high: return "High confidence"
        case .medium: return "Good"
        case .low: return "Check corners"
        case .implausible: return "Recheck needed"
        }
    }

    public var shortLabel: String {
        switch self {
        case .high: return "Exact"
        case .medium: return "Good"
        case .low: return "Check"
        case .implausible: return "Recheck"
        }
    }
}

/// Specific geometry, framing, or calibration issues detected during window measurement.
public enum MeasurementIssue: String, Codable, Equatable, Sendable, Hashable {
    case tooSmall
    case tooLarge
    case extremeAspect
    case perspectiveSkew
    case offPlane
    case cardTooSmall
    case cardSkewed
    case steepAngle
    case lowCoverage
    case photosDisagree
    case wideLens
}

/// Bounds and thresholds for sane homeowner window measurements (zero "LiDAR" or "ID-1" jargon).
public enum MeasurementSanityBounds {
    /// Plausible residential window width/height bounds in inches.
    public static let minDimensionIn = 6.0
    public static let maxDimensionIn = 160.0
    /// Extreme aspect ratio beyond 8:1 (e.g., 4 in × 48 in slit or mis-dragged handle).
    public static let maxAspectRatio = 8.0
    /// Perspective distortion limits on a 2D photo quadrilateral.
    public static let maxOppositeSideRatio = 1.45
    public static let severeOppositeSideRatio = 1.85
    public static let maxCornerSkewDeg = 22.0
    public static let severeCornerSkewDeg = 35.0
    /// Card calibration thresholds (share of photo long side).
    public static let minCardLongSideFrac = CardLimits.minLongSideFrac
    public static let recommendedCardLongSideFrac = 0.028
    public static let maxCardAspectDeviation = 0.20
    /// Camera viewing angle limits (degrees off straight-on).
    public static let warnViewAngleDeg = 32.0
    public static let severeViewAngleDeg = 46.0
    /// Minimum depth opening fill share before warning about clutter/coverage.
    public static let minGoodDepthFill = 0.52
    /// Minimum margin from photo edges (fraction of photo width/height) to flag clipped corners.
    public static let edgeMarginFrac = 0.01
}

/// Measured geometric properties of a 2D quadrilateral in photo pixels.
public struct QuadGeometryMetrics: Equatable, Sendable {
    public var topPx: Double
    public var rightPx: Double
    public var bottomPx: Double
    public var leftPx: Double
    public var longSidePx: Double
    public var shortSidePx: Double
    public var areaPx2: Double
    public var oppositeSideRatio: Double
    public var diagonalRatio: Double
    public var maxCornerSkewDeg: Double
    public var isConvex: Bool

    public init(
        topPx: Double,
        rightPx: Double,
        bottomPx: Double,
        leftPx: Double,
        longSidePx: Double,
        shortSidePx: Double,
        areaPx2: Double,
        oppositeSideRatio: Double,
        diagonalRatio: Double,
        maxCornerSkewDeg: Double,
        isConvex: Bool
    ) {
        self.topPx = topPx
        self.rightPx = rightPx
        self.bottomPx = bottomPx
        self.leftPx = leftPx
        self.longSidePx = longSidePx
        self.shortSidePx = shortSidePx
        self.areaPx2 = areaPx2
        self.oppositeSideRatio = oppositeSideRatio
        self.diagonalRatio = diagonalRatio
        self.maxCornerSkewDeg = maxCornerSkewDeg
        self.isConvex = isConvex
    }
}

/// Pure, testable quality & sanity report for a single window capture or calibration step.
public struct MeasurementAssessment: Equatable, Sendable {
    public var tier: MeasurementConfidenceTier
    public var issues: [MeasurementIssue]
    public var hints: [String]
    public var quadSkewDeg: Double?
    public var oppositeSideRatio: Double?
    public var cardCoverageFrac: Double?

    public var primaryHint: String? { hints.first }
    public var isPlausible: Bool { tier != .implausible }
    public var needsAttention: Bool { tier == .low || tier == .implausible }

    public init(
        tier: MeasurementConfidenceTier,
        issues: [MeasurementIssue] = [],
        hints: [String] = [],
        quadSkewDeg: Double? = nil,
        oppositeSideRatio: Double? = nil,
        cardCoverageFrac: Double? = nil
    ) {
        self.tier = tier
        self.issues = issues
        self.hints = hints
        self.quadSkewDeg = quadSkewDeg
        self.oppositeSideRatio = oppositeSideRatio
        self.cardCoverageFrac = cardCoverageFrac
    }
}

public enum WindowMeasurementQuality {
    /// Measures 2D quadrilateral geometry in photo pixels (accepts corners in any order via `CardSizing.orderedQuad`).
    public static func quadMetrics(_ points: [Vec2]) -> QuadGeometryMetrics? {
        guard let q = CardSizing.orderedQuad(points) else { return nil }
        func dist(_ a: Vec2, _ b: Vec2) -> Double { hypot(b.x - a.x, b.y - a.y) }
        let top = dist(q[0], q[1])
        let right = dist(q[1], q[2])
        let bottom = dist(q[3], q[2])
        let left = dist(q[0], q[3])
        let minSide = min(top, right, bottom, left)
        let maxSide = max(top, right, bottom, left)
        guard minSide > 1e-6 else { return nil }

        let d1 = dist(q[0], q[2])
        let d2 = dist(q[1], q[3])
        let diagRatio = max(d1, d2) / max(min(d1, d2), 1e-6)
        let horizRatio = max(top, bottom) / max(min(top, bottom), 1e-6)
        let vertRatio = max(left, right) / max(min(left, right), 1e-6)
        let oppRatio = max(horizRatio, vertRatio)

        var maxSkew = 0.0
        for i in 0..<4 {
            let prev = q[(i + 3) % 4]
            let curr = q[i]
            let next = q[(i + 1) % 4]
            let u = Vec2(prev.x - curr.x, prev.y - curr.y)
            let v = Vec2(next.x - curr.x, next.y - curr.y)
            let denom = hypot(u.x, u.y) * hypot(v.x, v.y)
            guard denom > 1e-9 else { return nil }
            let cosVal = max(-1.0, min(1.0, (u.x * v.x + u.y * v.y) / denom))
            let deg = acos(cosVal) * 180.0 / .pi
            maxSkew = max(maxSkew, abs(deg - 90.0))
        }

        var area = 0.0
        for i in 0..<4 {
            let a = q[i], b = q[(i + 1) % 4]
            area += a.x * b.y - b.x * a.y
        }

        guard [top, right, bottom, left, d1, d2, diagRatio, oppRatio, maxSkew, area].allSatisfy(\.isFinite) else {
            return nil
        }

        return QuadGeometryMetrics(
            topPx: top,
            rightPx: right,
            bottomPx: bottom,
            leftPx: left,
            longSidePx: maxSide,
            shortSidePx: minSide,
            areaPx2: abs(area) / 2.0,
            oppositeSideRatio: oppRatio,
            diagonalRatio: diagRatio,
            maxCornerSkewDeg: maxSkew,
            isConvex: true
        )
    }

    /// Checks residential window width/height bounds (`6"`–`160"`) and aspect ratio.
    public static func dimensionIssues(widthIn: Double, heightIn: Double) -> [MeasurementIssue] {
        guard widthIn.isFinite, heightIn.isFinite, widthIn > 0, heightIn > 0 else {
            return [.tooSmall]
        }
        var out: [MeasurementIssue] = []
        if min(widthIn, heightIn) < MeasurementSanityBounds.minDimensionIn {
            out.append(.tooSmall)
        }
        if max(widthIn, heightIn) > MeasurementSanityBounds.maxDimensionIn {
            out.append(.tooLarge)
        }
        let aspect = max(widthIn, heightIn) / max(min(widthIn, heightIn), 1e-6)
        if aspect > MeasurementSanityBounds.maxAspectRatio {
            out.append(.extremeAspect)
        }
        return out
    }

    /// Evaluates bank-card calibration quality on Step 1 before advancing to the window corners.
    public static func assessCardCalibration(cardCorners: [Vec2], imageWidthPx: Double, imageHeightPx: Double) -> MeasurementAssessment {
        guard imageWidthPx.isFinite, imageHeightPx.isFinite, imageWidthPx > 0, imageHeightPx > 0 else {
            return MeasurementAssessment(tier: .implausible, issues: [.cardTooSmall], hints: ["Take the photo again so the whole window and card are clear."])
        }
        let photoLong = max(imageWidthPx, imageHeightPx)
        guard let metrics = quadMetrics(cardCorners) else {
            return MeasurementAssessment(tier: .implausible, issues: [.cardSkewed], hints: ["Re-align the four corners around the bank card in order."])
        }
        let coverage = metrics.longSidePx / photoLong
        let meanAcross = (metrics.topPx + metrics.bottomPx) / 2.0
        let meanDown = (metrics.leftPx + metrics.rightPx) / 2.0
        let observedRatio = max(meanAcross, meanDown) / max(min(meanAcross, meanDown), 1e-6)
        let aspectErr = abs(observedRatio / AutoCorners.cardAspect - 1.0)
        guard [coverage, observedRatio, aspectErr].allSatisfy(\.isFinite) else {
            return MeasurementAssessment(tier: .implausible, issues: [.cardSkewed], hints: ["Re-align the four corners around the bank card in order."])
        }

        var issues: [MeasurementIssue] = []
        var hints: [String] = []

        if coverage < CardLimits.refuseLongSideFrac {
            issues.append(.cardTooSmall)
            hints.append("Move closer — the card is too small in this photo to measure accurately.")
        } else if coverage < MeasurementSanityBounds.recommendedCardLongSideFrac {
            issues.append(.cardTooSmall)
            hints.append("Move closer or zoom in so the card corners are sharp and easy to tap.")
        }

        if metrics.maxCornerSkewDeg > MeasurementSanityBounds.severeCornerSkewDeg
            || metrics.oppositeSideRatio > MeasurementSanityBounds.severeOppositeSideRatio
            || aspectErr > MeasurementSanityBounds.maxCardAspectDeviation {
            issues.append(.cardSkewed)
            hints.append("Re-align the reference card flat against trim or glass and tap the tip of each corner.")
        } else if metrics.maxCornerSkewDeg > MeasurementSanityBounds.maxCornerSkewDeg
            || metrics.oppositeSideRatio > MeasurementSanityBounds.maxOppositeSideRatio {
            issues.append(.steepAngle)
            hints.append("Hold phone level with the window so the card isn't tilted.")
        }

        let tier: MeasurementConfidenceTier
        if coverage < CardLimits.refuseLongSideFrac || metrics.maxCornerSkewDeg > MeasurementSanityBounds.severeCornerSkewDeg {
            tier = .implausible
        } else if issues.contains(.cardSkewed) || issues.contains(.steepAngle) {
            tier = .low
        } else if !issues.isEmpty {
            tier = .medium
        } else {
            tier = .high
        }

        return MeasurementAssessment(
            tier: tier,
            issues: issues,
            hints: hints,
            quadSkewDeg: metrics.maxCornerSkewDeg,
            oppositeSideRatio: metrics.oppositeSideRatio,
            cardCoverageFrac: coverage
        )
    }

    /// Evaluates a full bank-card photo measurement (card corners + window corners + computed `CardSize`).
    public static func assessCardPhoto(
        cardCorners: [Vec2],
        windowCorners: [Vec2],
        imageWidthPx: Double,
        imageHeightPx: Double,
        cardSize: CardSize?
    ) -> MeasurementAssessment {
        let cardCheck = assessCardCalibration(cardCorners: cardCorners, imageWidthPx: imageWidthPx, imageHeightPx: imageHeightPx)
        let windowMetrics = quadMetrics(windowCorners)

        var issues = cardCheck.issues
        var hints = cardCheck.hints

        if let m = windowMetrics {
            if m.maxCornerSkewDeg > MeasurementSanityBounds.maxCornerSkewDeg || m.oppositeSideRatio > MeasurementSanityBounds.maxOppositeSideRatio {
                if !issues.contains(.perspectiveSkew) { issues.append(.perspectiveSkew) }
                hints.append("Hold phone level with the window — the frame edges look steeply angled.")
            }
        } else {
            issues.append(.perspectiveSkew)
            hints.append("Check the four window corners — they don't form a clean frame.")
        }

        if let size = cardSize {
            let dimIssues = dimensionIssues(widthIn: size.widthIn, heightIn: size.heightIn)
            for d in dimIssues where !issues.contains(d) { issues.append(d) }
            if dimIssues.contains(.tooSmall) {
                hints.insert("Width or height is under 6 in — check the card and window corners.", at: 0)
            } else if dimIssues.contains(.tooLarge) {
                hints.insert("Size is over 160 in — check that the card is flat on the glass and corners match the frame.", at: 0)
            } else if dimIssues.contains(.extremeAspect) {
                hints.insert("Window proportions look unusually narrow — double-check all four corners.", at: 0)
            }

            if !size.viewAngleDeg.isFinite || size.viewAngleDeg > MeasurementSanityBounds.warnViewAngleDeg {
                if !issues.contains(.steepAngle) { issues.append(.steepAngle) }
                hints.append("Hold phone level with the window and stand straight in front of it.")
            }
            if !size.uncertaintyWidthIn.isFinite
                || !size.uncertaintyHeightIn.isFinite
                || !size.distanceIn.isFinite
                || !size.sizeRatio.isFinite
                || max(size.uncertaintyWidthIn, size.uncertaintyHeightIn) > WindowPreview.showableUncertaintyIn {
                if !issues.contains(.lowCoverage) { issues.append(.lowCoverage) }
                hints.append("Move closer so the card and window fill more of the frame.")
            }
            for r in size.reasons {
                let lower = r.lowercased()
                if lower.contains("wide lens") && !issues.contains(.wideLens) {
                    issues.append(.wideLens)
                    hints.append("Switch to the main 1× camera — the wide lens bends edges.")
                }
                if lower.contains("not look like a credit card") && !issues.contains(.cardSkewed) {
                    issues.append(.cardSkewed)
                    hints.insert("Re-align the reference card flat against trim or glass.", at: 0)
                }
            }
        } else {
            if !issues.contains(.offPlane) { issues.append(.offPlane) }
            hints.append("Check the card and window corners — a size couldn't be computed from these points.")
        }

        // Deduplicate hints preserving order
        var seenHints = Set<String>()
        let uniqueHints = hints.filter { seenHints.insert($0).inserted }

        let tier: MeasurementConfidenceTier
        if issues.contains(.tooSmall) || issues.contains(.tooLarge) || issues.contains(.lowCoverage) || cardCheck.tier == .implausible || windowMetrics == nil || cardSize == nil {
            tier = .implausible
        } else if issues.contains(.cardSkewed) || issues.contains(.extremeAspect) || (cardSize?.quality == .check && issues.contains(.steepAngle)) {
            tier = .low
        } else if !issues.isEmpty || cardSize?.quality == .check {
            tier = .medium
        } else {
            tier = .high
        }

        return MeasurementAssessment(
            tier: tier,
            issues: issues,
            hints: uniqueHints,
            quadSkewDeg: windowMetrics?.maxCornerSkewDeg ?? cardCheck.quadSkewDeg,
            oppositeSideRatio: windowMetrics?.oppositeSideRatio ?? cardCheck.oppositeSideRatio,
            cardCoverageFrac: cardCheck.cardCoverageFrac
        )
    }

    /// Evaluates a freeze-frame AR window edit in real time (dimension bounds, perspective skew, multi-photo agreement, depth fill).
    public static func assessFreezeFrame(
        result: FrozenResult?,
        outlinePx: [Vec2],
        agreement: FrozenMeasure.Combined?,
        depthFill: Double? = nil
    ) -> MeasurementAssessment {
        guard let result = result else {
            return MeasurementAssessment(
                tier: .implausible,
                issues: [.offPlane],
                hints: ["Drag the corners onto the window frame so all four sit on the wall."]
            )
        }

        var issues: [MeasurementIssue] = []
        var hints: [String] = []

        let dimIssues = dimensionIssues(widthIn: result.widthIn, heightIn: result.heightIn)
        issues.append(contentsOf: dimIssues)
        if dimIssues.contains(.tooSmall) {
            hints.append("Size is under 6 in — drag the corners out to the full window opening.")
        } else if dimIssues.contains(.tooLarge) {
            hints.append("Size is over 160 in — check that the corners sit on the window frame, not the whole wall.")
        } else if dimIssues.contains(.extremeAspect) {
            hints.append("Proportions look very narrow — double-check all four corners.")
        }

        let metrics = quadMetrics(outlinePx)
        if let m = metrics {
            if m.maxCornerSkewDeg > MeasurementSanityBounds.severeCornerSkewDeg || m.oppositeSideRatio > MeasurementSanityBounds.severeOppositeSideRatio {
                issues.append(.perspectiveSkew)
                hints.append("Hold phone level with the window or retake straight in front — edges look steeply skewed.")
            } else if m.maxCornerSkewDeg > MeasurementSanityBounds.maxCornerSkewDeg || m.oppositeSideRatio > MeasurementSanityBounds.maxOppositeSideRatio {
                issues.append(.steepAngle)
                hints.append("Slight angle detected — check that the yellow outline matches the frame.")
            }
        }

        if result.disagrees || result.size.quality == .check
            || !result.size.uncertaintyWidthIn.isFinite || !result.size.uncertaintyHeightIn.isFinite
            || !result.distanceM.isFinite {
            issues.append(.offPlane)
            if let flagged = result.flaggedHandle {
                hints.append("Corner \(flagged + 1) looks off the frame — drag it onto the corner.")
            } else {
                hints.append("Opposite sides look uneven — adjust the corners onto the frame.")
            }
        }

        if let agree = agreement, !agree.disagreeIn.isFinite || agree.disagrees {
            issues.append(.photosDisagree)
            let delta = agree.disagreeIn.isFinite ? Eighths.format(agree.disagreeIn) : "a wide margin"
            hints.append("Photos differ by \(delta) in — check corners or retake.")
        }

        if let fill = depthFill, !fill.isFinite || fill < MeasurementSanityBounds.minGoodDepthFill {
            issues.append(.lowCoverage)
            hints.append("Depth reading was partial — double-check the outline on all four sides.")
        }

        let tier: MeasurementConfidenceTier
        if !dimIssues.isEmpty || (metrics?.maxCornerSkewDeg ?? 0) > MeasurementSanityBounds.severeCornerSkewDeg {
            tier = dimIssues.contains(.tooSmall) || dimIssues.contains(.tooLarge) ? .implausible : .low
        } else if issues.contains(.offPlane) || issues.contains(.photosDisagree) || issues.contains(.perspectiveSkew) {
            tier = .low
        } else if !issues.isEmpty {
            tier = .medium
        } else {
            tier = .high
        }

        return MeasurementAssessment(
            tier: tier,
            issues: issues,
            hints: hints,
            quadSkewDeg: metrics?.maxCornerSkewDeg,
            oppositeSideRatio: metrics?.oppositeSideRatio
        )
    }

    /// Confidence tier for a saved/merged window row in review lists (`ListScreen`, `ReadyScreen`).
    public static func tierForRow(widthIn: Double?, heightIn: Double?, uncertaintyIn: Double?, needsCheck: Bool, scale: WindowPhotoScale) -> MeasurementConfidenceTier {
        if let w = widthIn, let h = heightIn, !dimensionIssues(widthIn: w, heightIn: h).isEmpty {
            return .implausible
        }
        if let u = uncertaintyIn, !u.isFinite {
            return .implausible
        }
        if needsCheck {
            return .low
        }
        switch scale {
        case .ar(let s):
            if let u = uncertaintyIn, u > 0.5 { return .medium }
            return s.device == .arkitLidar ? .high : .medium
        case .card:
            if let u = uncertaintyIn, u > 0.75 { return .low }
            return .medium
        case .roomplan(let s):
            guard s.widthM.isFinite, s.heightM.isFinite else { return .implausible }
            return s.confidence == .high ? .medium : .low
        case .other:
            return .medium
        }
    }
}

/// Actionable live HUD state derived from `ScanStep` and camera/lighting/tracking observations.
public struct ScanHudStatus: Equatable, Sendable {
    public enum Tone: Equatable, Sendable {
        case good, caution, action
    }

    public var sensorBadge: String
    public var lockBadge: String
    public var lockTone: Tone
    public var distanceBadge: String?
    public var distanceTone: Tone
    public var stabilityBadge: String?
    public var lightingBadge: String?

    public init(
        sensorBadge: String,
        lockBadge: String,
        lockTone: Tone,
        distanceBadge: String? = nil,
        distanceTone: Tone = .good,
        stabilityBadge: String? = nil,
        lightingBadge: String? = nil
    ) {
        self.sensorBadge = sensorBadge
        self.lockBadge = lockBadge
        self.lockTone = lockTone
        self.distanceBadge = distanceBadge
        self.distanceTone = distanceTone
        self.stabilityBadge = stabilityBadge
        self.lightingBadge = lightingBadge
    }

    /// Computes live framing, distance, stability, and lighting cues for the AR scan HUD.
    public static func evaluate(
        step: ScanStep?,
        isDepthSensor: Bool,
        windowLocked: Bool,
        findingWindow: Bool,
        closeupsOnly: Bool = false
    ) -> ScanHudStatus {
        let sensorBadge = isDepthSensor ? "Depth sensor" : "Camera"
        let lockBadge: String
        let lockTone: Tone
        if windowLocked {
            lockBadge = "Window locked"
            lockTone = .good
        } else if findingWindow || step?.coach.code == .findingWindow {
            lockBadge = "Finding window"
            lockTone = .caution
        } else {
            lockBadge = closeupsOnly ? "Ready for close-ups" : "Aim at window"
            lockTone = .caution
        }

        var distanceBadge: String?
        var distanceTone: Tone = .good
        if let t = step?.target, let d = t.distanceM, d.isFinite, d > 0 {
            let feet = d * 3.28084
            let cfg = ScanGuideConfig()
            if d > cfg.farM {
                distanceBadge = String(format: "%.1f ft · Move closer", feet)
                distanceTone = .action
            } else if d < cfg.nearM {
                distanceBadge = String(format: "%.1f ft · Step back", feet)
                distanceTone = .action
            } else if t.centred {
                distanceBadge = String(format: "%.1f ft · Hold steady", feet)
                distanceTone = .good
            } else {
                distanceBadge = String(format: "%.1f ft · Center corner", feet)
                distanceTone = .caution
            }
        }

        var stabilityBadge: String?
        var lightingBadge: String?
        if let code = step?.coach.code {
            switch code {
            case .tooFast: stabilityBadge = "Slow down"
            case .trackingLimited: stabilityBadge = "Tracking limited"
            case .lowDetail: stabilityBadge = "Add detail / step back"
            case .tooDark: lightingBadge = "Too dark"
            case .tooBright: lightingBadge = "Too bright"
            case .windowNotInView: stabilityBadge = "Fit whole window"
            default: break
            }
        }

        return ScanHudStatus(
            sensorBadge: sensorBadge,
            lockBadge: lockBadge,
            lockTone: lockTone,
            distanceBadge: distanceBadge,
            distanceTone: distanceTone,
            stabilityBadge: stabilityBadge,
            lightingBadge: lightingBadge
        )
    }
}
