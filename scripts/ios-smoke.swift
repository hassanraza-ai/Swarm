import Foundation
import Vision

let screenshot = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try VNImageRequestHandler(url: screenshot).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  .joined(separator: " ").lowercased()
let linked = CommandLine.arguments.contains("--linked")
guard text.contains("connect your phone") && (!linked || text.contains("task link received")) else {
  // Only emit known UI states. Keep OCR text out of workflow logs.
  let states = [
    ("starting swarm", "HTML loaded"),
    ("connecting to swarm", "React started"),
    ("unable to load", "workspace unavailable"),
    ("forget this phone", "phone recovery"),
    ("workspace address", "pairing form"),
    ("connect your phone", "pairing heading"),
    ("task link received", "task link")
  ].compactMap { text.contains($0.0) ? $0.1 : nil }
  let stage = states.isEmpty ? "No known Swarm text" : states.joined(separator: ", ")
  print("Expected heading missing. \(stage). Recognized \(request.results?.count ?? 0) text regions.")
  exit(1)
}
print("The iOS WebView rendered the Swarm pairing screen.")
