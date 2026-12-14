// Times each key's wait for the card (KeystrokeTiming.swift) and logs it per
// app, so the slow step can be found in the app it is slow in. Only times and
// bundle IDs are logged, never what was typed (zsh has a `log` of its own,
// hence the full path below). Each timing is logged at debug
// level, and every app's percentiles every `latencySummaryEvery` timings:
//   /usr/bin/log stream --level debug --predicate 'subsystem == "ca.mylasso.app" AND category == "latency"'
//   /usr/bin/log show --last 1h --predicate 'subsystem == "ca.mylasso.app" AND category == "latency"'

import Cocoa
import os

let latencyLog = Logger(subsystem: "ca.mylasso.app", category: "latency")

extension GlobalAssistant {
    static let latencySummaryEvery = 50

    func timeKey() {
        keystrokeTiming.keyArrived(at: KeystrokeTiming.now)
    }

    /// The card now shows the field as the timed read found it.
    func timeCardShown(path: KeystrokeTiming.Path, read: Int?) {
        let samples = keystrokeTiming.shown(read, at: KeystrokeTiming.now, path: path)
        guard !samples.isEmpty else { return }
        let app = Self.frontmostBundleID ?? "unknown"
        var summary = latencyByApp[app] ?? LatencySummary()
        for sample in samples {
            let steps = KeystrokeTiming.Step.allCases.compactMap { step in
                sample.steps[step].map { "\(step.rawValue) \(String(format: "%.1f", $0))" }
            }.joined(separator: ", ")
            latencyLog.debug("\(app, privacy: .public) \(sample.path.rawValue, privacy: .public) \(String(format: "%.1f", sample.total), privacy: .public) ms: \(steps, privacy: .public)")
            summary.add(sample)
            if summary.added % Self.latencySummaryEvery == 0 {
                latencyLog.notice("\(app, privacy: .public) \(summary.line, privacy: .public)")
            }
        }
        latencyByApp[app] = summary
    }

    /// The `serverMs` the predict route reports with its answer.
    static func serverMs(_ data: Data) -> Double? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return serverMs(from: root)
    }

    static func serverMs(from root: [String: Any]) -> Double? {
        (root["serverMs"] as? NSNumber)?.doubleValue
    }
}
