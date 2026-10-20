import XCTest

@MainActor
final class ProbeUITests: XCTestCase {
  private let app = XCUIApplication(bundleIdentifier: "dev.earlydreamer.kawaiihermesprobe")

  override func setUp() { continueAfterFailure = false }

  private func visible(_ element: XCUIElement) {
    for _ in 0..<10 {
      if element.isHittable { return }
      app.swipeUp()
    }
    XCTAssertTrue(element.isHittable, "Probe control must be visible")
  }

  private func metrics(_ stage: String) {
    let element = app.staticTexts["probe-metrics"]
    visible(element)
    // Only numeric diagnostic labels; never print the app tree, URL or credentials.
    print("PROBE_METRICS \(stage): \(element.label)")
  }

  private func roleCount(_ role: String) -> Int {
    // RN iOS exposes a text wrapper and its leaf at the identical frame.
    // Count leaves so a real second rendered message still fails the assertion.
    app.staticTexts.matching(identifier: role).allElementsBoundByIndex
      .filter { $0.descendants(matching: .staticText).count == 0 }.count
  }

  func test01OpenOfficialLogin() {
    app.activate()
    let login = app.buttons["공식 로그인"]
    XCTAssertTrue(login.waitForExistence(timeout: 20))
    login.tap()
    // Human enters credentials in the system Safari sheet after this method ends.
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20), "System login browser must appear")
    print("PROBE_OFFICIAL_BROWSER_OPENED")
  }

  func test02ConversationAndRestore() {
    app.terminate()
    app.launch()
    let saved = app.buttons["저장 로그인으로 연결"]
    XCTAssertTrue(saved.waitForExistence(timeout: 20))
    saved.tap()
    let create = app.buttons["새 검증 대화"]
    XCTAssertTrue(create.waitForExistence(timeout: 30), "Official login must finish first")
    XCTAssertTrue(create.isEnabled)
    create.tap()
    let send = app.buttons["메시지 전송"]
    visible(send)
    XCTAssertTrue(NSPredicate(format: "enabled == true").evaluate(with: send))
    send.tap()
    let first = app.staticTexts.matching(identifier: "RN 연결 확인").firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 100), "First canonical response must arrive")
    XCTAssertEqual(roleCount("나"), 1)
    XCTAssertEqual(roleCount("Hermes"), 1)
    metrics("first-complete")

    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 25)
    app.activate()
    XCTAssertTrue(first.waitForExistence(timeout: 30))
    XCTAssertEqual(roleCount("나"), 1)
    XCTAssertEqual(roleCount("Hermes"), 1)
    metrics("completed-background-restore")

    let composer = app.textViews["검증 메시지"]
    visible(composer)
    composer.tap()
    composer.typeText("Do not use tools. Write the numbers 1 through 80, one per line, and nothing else.")
    visible(send)
    send.tap()
    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 25)
    app.activate()
    let numeric = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "1\n2\n3")).firstMatch
    XCTAssertTrue(numeric.waitForExistence(timeout: 60), "Background response must be restored")
    let numbers = numeric.label.split(whereSeparator: { $0.isWhitespace }).compactMap { Int($0) }
    XCTAssertEqual(numbers, Array(1...80))
    XCTAssertEqual(roleCount("나"), 2)
    XCTAssertEqual(roleCount("Hermes"), 2)
    metrics("response-background-restore")
    print("PROBE_TWO_TURNS_NO_DUPLICATES")
  }

  func test03ColdRestore() {
    app.terminate()
    app.launch()
    let saved = app.buttons["저장 로그인으로 연결"]
    XCTAssertTrue(saved.waitForExistence(timeout: 20))
    saved.tap()
    XCTAssertTrue(app.buttons["새 검증 대화"].waitForExistence(timeout: 30))
    XCTAssertTrue(app.staticTexts.matching(identifier: "RN 연결 확인").firstMatch.waitForExistence(timeout: 30))
    let numeric = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "1\n2\n3")).firstMatch
    XCTAssertTrue(numeric.waitForExistence(timeout: 30))
    XCTAssertEqual(numeric.label.split(whereSeparator: { $0.isWhitespace }).compactMap { Int($0) }, Array(1...80))
    XCTAssertEqual(roleCount("나"), 2)
    XCTAssertEqual(roleCount("Hermes"), 2)
    metrics("cold-restore")
    print("PROBE_COLD_RESTORE_TWO_TURNS_NO_DUPLICATES")
  }

}
