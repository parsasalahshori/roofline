import Foundation
import RooflineCore
import XCTest

final class WindowQualityTests: XCTestCase {
    func testDimensionSanityBounds() {
        XCTAssertEqual(WindowMeasurementQuality.dimensionIssues(widthIn: 34.5, heightIn: 55.25), [])
        XCTAssertTrue(WindowMeasurementQuality.dimensionIssues(widthIn: 5.0, heightIn: 40).contains(.tooSmall))
        XCTAssertTrue(WindowMeasurementQuality.dimensionIssues(widthIn: 168.0, heightIn: 60).contains(.tooLarge))
        XCTAssertTrue(WindowMeasurementQuality.dimensionIssues(widthIn: 10.0, heightIn: 100.0).contains(.extremeAspect))
    }

    func testCardCalibrationRejectsTinyOrSeverelySkewedCard() {
        let tiny = [Vec2(500, 500), Vec2(520, 500), Vec2(520, 513), Vec2(500, 513)]
        let tinyRes = WindowMeasurementQuality.assessCardCalibration(cardCorners: tiny, imageWidthPx: 3024, imageHeightPx: 4032)
        XCTAssertEqual(tinyRes.tier, .implausible)
        XCTAssertTrue(tinyRes.issues.contains(.cardTooSmall))

        let skewed = [Vec2(500, 500), Vec2(680, 540), Vec2(750, 690), Vec2(460, 650)]
        let skewedRes = WindowMeasurementQuality.assessCardCalibration(cardCorners: skewed, imageWidthPx: 3024, imageHeightPx: 4032)
        XCTAssertTrue(skewedRes.needsAttention)
    }

    func testScanHudStatusFormatsLiveDistanceAndCues() {
        let target = ScanTarget(corner: 1, offsetPortrait: Vec2(0, 0), distanceM: 0.55, centred: true, rightDistance: true)
        let step = ScanStep(phase: .closeups, coach: ScanCoach(.closeupHold, corner: 1), regularKept: 6, closeupsKept: [true, false, false, false], closeupsDone: 1, target: target)
        let status = ScanHudStatus.evaluate(step: step, isDepthSensor: true, windowLocked: true, findingWindow: false)
        XCTAssertEqual(status.sensorBadge, "Depth sensor")
        XCTAssertEqual(status.lockBadge, "Window locked")
        XCTAssertEqual(status.distanceTone, .good)
        XCTAssertTrue(status.distanceBadge?.contains("Hold steady") == true)
    }

    func testNonFiniteMetricsNeverReturnHighConfidence() {
        let cardW = 200.0
        let cardH = cardW / AutoCorners.cardAspect
        let goodCard = [Vec2(1000, 1500), Vec2(1000 + cardW, 1500), Vec2(1000 + cardW, 1500 + cardH), Vec2(1000, 1500 + cardH)]
        let goodWin = [Vec2(500, 500), Vec2(2500, 500), Vec2(2500, 3500), Vec2(500, 3500)]
        let nanSize = CardSize(widthIn: 36, heightIn: 54, uncertaintyWidthIn: .nan, uncertaintyHeightIn: .nan, quality: .good, reasons: [], distanceIn: 48, viewAngleDeg: .nan, sizeRatio: 16)
        let assess = WindowMeasurementQuality.assessCardPhoto(cardCorners: goodCard, windowCorners: goodWin, imageWidthPx: 3024, imageHeightPx: 4032, cardSize: nanSize)
        XCTAssertEqual(assess.tier, .implausible)

        let infCal = WindowMeasurementQuality.assessCardCalibration(cardCorners: goodCard, imageWidthPx: .infinity, imageHeightPx: 4032)
        XCTAssertEqual(infCal.tier, .implausible)

        let lidar = WindowPhotoScale.ar(ArScale(pointsM: [], trackingLostCount: 0, device: .arkitLidar, cornerSpreadM: nil))
        XCTAssertEqual(WindowMeasurementQuality.tierForRow(widthIn: 36, heightIn: 48, uncertaintyIn: .nan, needsCheck: false, scale: lidar), .implausible)
    }
}
