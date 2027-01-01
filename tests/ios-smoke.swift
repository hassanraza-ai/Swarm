import XCTest

final class TaskLinks: XCTestCase {
    @MainActor
    func testUnpairedTaskLink() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        defer {
            let image = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
            image.name = "Task link"
            image.lifetime = .keepAlways
            add(image)
        }

        print("SWARM_PAIRING_ACTIVATION_STARTED")
        app.activate()
        print("SWARM_PAIRING_ACTIVATION_FINISHED")

        func label(_ text: String) -> XCUIElement {
            app.webViews.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
        }
        let pairing = label("Connect your phone")
        let linked = label("Task link received")
        XCTAssertTrue(pairing.waitForExistence(timeout: 30))
        XCTAssertFalse(linked.exists)

        // Address the running test app directly. simctl openurl can leave the
        // simulator waiting for a system confirmation over the pairing form.
        let url = try XCTUnwrap(URL(string: "swarmhq://task/663ad637-4c38-477e-80bc-02ef17aa7af8/1aef2986-bf8c-4c5b-98fd-d134c67f69a0/csv-1"))
        app.open(url)
        XCTAssertTrue(linked.waitForExistence(timeout: 30))
        XCTAssertTrue(pairing.exists)
        XCTAssertFalse(label("View linked task").exists)
    }
}
