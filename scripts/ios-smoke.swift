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
  print("Expected pairing or task heading missing. Recognized \(request.results?.count ?? 0) text regions.")
  exit(1)
}
print("The iOS WebView rendered the Swarm pairing screen.")
