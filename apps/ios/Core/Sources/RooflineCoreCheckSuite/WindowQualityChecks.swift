import Foundation
import RooflineCore

public let windowQualityChecks: [Check] = [
    Check("WindowMeasurementQuality: dimension sanity bounds (< 6 in, > 160 in, extreme aspect)") { ctx in
        ctx.equal(WindowMeasurementQuality.dimensionIssues(widthIn: 36, heightIn: 60), [])
        ctx.equal(WindowMeasurementQuality.dimensionIssues(widthIn: 6, heightIn: 160), [.extremeAspect])
        ctx.equal(WindowMeasurementQuality.dimensionIssues(widthIn: 5.5, heightIn: 48), [.tooSmall, .extremeAspect])
        ctx.equal(WindowMeasurementQuality.dimensionIssues(widthIn: 165, heightIn: 60), [.tooLarge])
        ctx.equal(WindowMeasurementQuality.dimensionIssues(widthIn: 12, heightIn: 110), [.extremeAspect])
        ctx.equal(WindowMeasurementQuality.dimensionIssues(widthIn: 0, heightIn: 48), [.tooSmall])
    },

    Check("WindowMeasurementQuality: quadMetrics detects skew, foreshortening and invalid quads") { ctx in
        let clean = [Vec2(100, 100), Vec2(400, 100), Vec2(400, 600), Vec2(100, 600)]
        let mClean = WindowMeasurementQuality.quadMetrics(clean)
        ctx.expect(mClean != nil, "clean rectangle produces metrics")
        ctx.near(mClean?.maxCornerSkewDeg, 0, 1e-6)
        ctx.near(mClean?.oppositeSideRatio, 1, 1e-6)

        // Heavily foreshortened trapezoid
        let skewed = [Vec2(160, 120), Vec2(340, 140), Vec2(460, 620), Vec2(60, 560)]
        let mSkew = WindowMeasurementQuality.quadMetrics(skewed)
        ctx.expect((mSkew?.maxCornerSkewDeg ?? 0) > 15, "trapezoid reports skew")
        ctx.expect((mSkew?.oppositeSideRatio ?? 1) > 1.5, "trapezoid reports opposite-side ratio")

        // Dart (non-convex) returns nil
        let dart = [Vec2(100, 100), Vec2(400, 100), Vec2(250, 220), Vec2(400, 500)]
        ctx.expect(WindowMeasurementQuality.quadMetrics(dart) == nil, "concave dart quad returns nil")
    },

    Check("WindowMeasurementQuality: card calibration checks pixel coverage and skew") { ctx in
        // Clean card at ~5% of 4032 px photo long side, 85.6 : 53.98 aspect
        let cardW = 200.0
        let cardH = cardW / AutoCorners.cardAspect
        let goodCard = [Vec2(1000, 1500), Vec2(1000 + cardW, 1500), Vec2(1000 + cardW, 1500 + cardH), Vec2(1000, 1500 + cardH)]
        let good = WindowMeasurementQuality.assessCardCalibration(cardCorners: goodCard, imageWidthPx: 3024, imageHeightPx: 4032)
        ctx.equal(good.tier, .high)
        ctx.equal(good.hints, [])

        // Tiny card (< 0.75% of 4032 px)
        let tinyCard = [Vec2(1000, 1500), Vec2(1024, 1500), Vec2(1024, 1515), Vec2(1000, 1515)]
        let tiny = WindowMeasurementQuality.assessCardCalibration(cardCorners: tinyCard, imageWidthPx: 3024, imageHeightPx: 4032)
        ctx.equal(tiny.tier, .implausible)
        ctx.expect(tiny.issues.contains(.cardTooSmall), "flags tiny card")
        ctx.expect(tiny.primaryHint?.localizedCaseInsensitiveContains("closer") == true, "advises moving closer")

        // Skewed / squashed card
        let skewedCard = [Vec2(1000, 1500), Vec2(1180, 1520), Vec2(1240, 1690), Vec2(970, 1660)]
        let skewed = WindowMeasurementQuality.assessCardCalibration(cardCorners: skewedCard, imageWidthPx: 3024, imageHeightPx: 4032)
        ctx.expect(skewed.needsAttention, "skewed card needs attention")
        ctx.expect(skewed.issues.contains(.cardSkewed) || skewed.issues.contains(.steepAngle), "flags card skew or angle")
    },

    Check("WindowMeasurementQuality: card photo assessment catches implausible window bounds and steep angles") { ctx in
        let cardW = 200.0
        let cardH = cardW / AutoCorners.cardAspect
        let goodCard = [Vec2(1000, 1500), Vec2(1000 + cardW, 1500), Vec2(1000 + cardW, 1500 + cardH), Vec2(1000, 1500 + cardH)]
        let goodWin = [Vec2(500, 500), Vec2(2500, 500), Vec2(2500, 3500), Vec2(500, 3500)]
        let okSize = CardSize(widthIn: 36, heightIn: 54, uncertaintyWidthIn: 0.25, uncertaintyHeightIn: 0.3, quality: .good, reasons: [], distanceIn: 48, viewAngleDeg: 5, sizeRatio: 16)
        let ok = WindowMeasurementQuality.assessCardPhoto(cardCorners: goodCard, windowCorners: goodWin, imageWidthPx: 3024, imageHeightPx: 4032, cardSize: okSize)
        ctx.equal(ok.tier, .high)

        let hugeSize = CardSize(widthIn: 175, heightIn: 60, uncertaintyWidthIn: 0.8, uncertaintyHeightIn: 0.4, quality: .check, reasons: [], distanceIn: 48, viewAngleDeg: 40, sizeRatio: 50)
        let bad = WindowMeasurementQuality.assessCardPhoto(cardCorners: goodCard, windowCorners: goodWin, imageWidthPx: 3024, imageHeightPx: 4032, cardSize: hugeSize)
        ctx.equal(bad.tier, .implausible)
        ctx.expect(bad.issues.contains(.tooLarge), "flags > 160 in")
        ctx.expect(bad.issues.contains(.steepAngle), "flags steep view angle")
    },

    Check("WindowMeasurementQuality: freeze-frame assessment evaluates bounds, skew, depth fill and disagreement") { ctx in
        let wall = Plane(point: Vec3(0, 0, -2), normal: Vec3(0, 0, 1))!
        let viewer = Vec3(0, 1.4, 0)
        let rect = FrozenRect(plane: wall, viewer: viewer, left: -0.45, right: 0.45, top: 2.0, bottom: 0.8)!
        let cam = Mat4.rigid(right: Vec3(0, -1, 0), up: Vec3(1, 0, 0), back: Vec3(0, 0, 1), origin: viewer)
        let view = FrozenView(cameraTransform: cam, intrinsics: CameraIntrinsics(fx: 1400, fy: 1400, cx: 960, cy: 720, width: 1920, height: 1440), wall: wall, depth: nil, photoWidthPx: 1440, photoHeightPx: 1920, depthSensorPhone: true)
        let cleanResult = FrozenMeasure.measure(rect: rect, view: view)!
        let outline = FrozenMeasure.drawing(cleanResult, view: view)!.outline
        let clean = WindowMeasurementQuality.assessFreezeFrame(result: cleanResult, outlinePx: outline, agreement: nil, depthFill: 0.85)
        ctx.equal(clean.tier, .high)
        ctx.expect(!clean.needsAttention, "clean capture needs no attention")

        // Tiny < 6 in opening
        let tinyRect = FrozenRect(plane: wall, viewer: viewer, left: 0, right: 0.12, top: 1.5, bottom: 1.38)!
        let tinyResult = FrozenMeasure.measure(rect: tinyRect, view: view)!
        let tinyOutline = FrozenMeasure.drawing(tinyResult, view: view)!.outline
        let tiny = WindowMeasurementQuality.assessFreezeFrame(result: tinyResult, outlinePx: tinyOutline, agreement: nil, depthFill: 0.8)
        ctx.equal(tiny.tier, .implausible)
        ctx.expect(tiny.issues.contains(.tooSmall), "flags < 6 in")

        // Partial depth fill
        let lowFill = WindowMeasurementQuality.assessFreezeFrame(result: cleanResult, outlinePx: outline, agreement: nil, depthFill: 0.42)
        ctx.equal(lowFill.tier, .medium)
        ctx.expect(lowFill.issues.contains(.lowCoverage), "flags partial depth fill")
    },

    Check("ScanHudStatus: live cues produce clear framing, distance, stability and lighting badges") { ctx in
        let targetFar = ScanTarget(corner: 0, offsetPortrait: Vec2(0, 0), distanceM: 1.1, centred: true, rightDistance: false)
        let stepFar = ScanStep(phase: .closeups, coach: ScanCoach(.closeupFar, corner: 0), regularKept: 6, closeupsKept: [false, false, false, false], closeupsDone: 0, target: targetFar)
        let farStatus = ScanHudStatus.evaluate(step: stepFar, isDepthSensor: true, windowLocked: true, findingWindow: false)
        ctx.equal(farStatus.sensorBadge, "Depth sensor")
        ctx.equal(farStatus.lockBadge, "Window locked")
        ctx.equal(farStatus.distanceTone, .action)
        ctx.expect(farStatus.distanceBadge?.contains("Move closer") == true, "shows move closer cue")

        let stepDark = ScanStep(phase: .sweep, coach: ScanCoach(.tooDark), regularKept: 2, closeupsKept: [false, false, false, false], closeupsDone: 0)
        let darkStatus = ScanHudStatus.evaluate(step: stepDark, isDepthSensor: false, windowLocked: false, findingWindow: true)
        ctx.equal(darkStatus.sensorBadge, "Camera")
        ctx.equal(darkStatus.lockBadge, "Finding window")
        ctx.equal(darkStatus.lightingBadge, "Too dark")
    },

    Check("WindowMeasurementQuality: tierForRow classifies saved rows cleanly") { ctx in
        let lidar = WindowPhotoScale.ar(ArScale(pointsM: [], trackingLostCount: 0, device: .arkitLidar, cornerSpreadM: nil))
        let card = WindowPhotoScale.card(CardScale(cardCorners: []))
        let scan = WindowPhotoScale.roomplan(RoomPlanScale(widthM: 1, heightM: 1.5, confidence: .medium))
        ctx.equal(WindowMeasurementQuality.tierForRow(widthIn: 36, heightIn: 48, uncertaintyIn: 0.25, needsCheck: false, scale: lidar), .high)
        ctx.equal(WindowMeasurementQuality.tierForRow(widthIn: 36, heightIn: 48, uncertaintyIn: 0.35, needsCheck: false, scale: card), .medium)
        ctx.equal(WindowMeasurementQuality.tierForRow(widthIn: 36, heightIn: 48, uncertaintyIn: 1.5, needsCheck: false, scale: scan), .low)
        ctx.equal(WindowMeasurementQuality.tierForRow(widthIn: 4.5, heightIn: 48, uncertaintyIn: 0.2, needsCheck: false, scale: lidar), .implausible)
    },

    Check("WindowMeasurementQuality: non-finite CardSize metrics (NaN/Inf) must not return high confidence") { ctx in
        let cardW = 200.0
        let cardH = cardW / AutoCorners.cardAspect
        let goodCard = [Vec2(1000, 1500), Vec2(1000 + cardW, 1500), Vec2(1000 + cardW, 1500 + cardH), Vec2(1000, 1500 + cardH)]
        let goodWin = [Vec2(500, 500), Vec2(2500, 500), Vec2(2500, 3500), Vec2(500, 3500)]
        let nanSize = CardSize(widthIn: 36, heightIn: 54, uncertaintyWidthIn: .nan, uncertaintyHeightIn: .nan, quality: .good, reasons: [], distanceIn: 48, viewAngleDeg: .nan, sizeRatio: 16)
        let assess = WindowMeasurementQuality.assessCardPhoto(cardCorners: goodCard, windowCorners: goodWin, imageWidthPx: 3024, imageHeightPx: 4032, cardSize: nanSize)
        ctx.expect(assess.tier != .high, "NaN viewAngleDeg/uncertainty must not pass as high confidence")
    },
]
