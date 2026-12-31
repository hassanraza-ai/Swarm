import Foundation
import Vision

let screenshot = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try VNImageRequestHandler(url: screenshot).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  .joined(separator: " ").lowercased()
guard text.contains("connect your phone") else {
  print("The iOS simulator did not display the Swarm pairing screen.")
  exit(1)
}
print("The iOS WebView rendered the Swarm pairing screen.")
