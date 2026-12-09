// How long the card takes to follow a key, and where that time goes.
//
// Apple's predictive text answers inside the app that draws the text. Lasso
// reads the field through Accessibility and asks its local server, so a key
// passes through these steps before the card shows what it typed:
//   wait       the key, to its own read of the field beginning (the settle between keys)
//   overtaken  its own read, to the read the card answered beginning: the
//              answers newer keys made stale while typing went on
//   read       the Accessibility read of the field
//   queue      the read done, to the server asked (an answer in flight holds a new ask)
//   server     the server finding suggestions, as it reports (`serverMs`)
//   transport  the rest of the trip to the server and back
//   check      the field read again to see it still holds the words answered
//   draw       the card laid out and shown
// The steps a path skips are left out, and the rest add up to the total.
// Times are seconds of system uptime; samples are milliseconds. No typed text
// is kept, only times.

import Foundation

struct KeystrokeTiming {
    /// How the card caught up with the key.
    enum Path: String {
        /// The server's answer for the words with the key in them.
        case answer
        /// The server's answer for the field as the key should have left it,
        /// asked before the field was read, then checked against it.
        case shadow
        /// The list on screen narrowed to letters typed on (TypedAhead.swift).
        case typedAhead
        /// An answer for words typed past, shown where it still fits.
        case lateAnswer
    }

    enum Step: String, CaseIterable {
        case wait, overtaken, read, queue, server, transport, check, draw
    }

    /// One key's wait for the card, in milliseconds.
    struct Sample: Equatable {
        let total: Double
        let steps: [Step: Double]
        let path: Path
    }

    private struct Read {
        let id: Int
        let keys: [TimeInterval]
        let began: TimeInterval
        var finished: TimeInterval?
        var asked: TimeInterval?
        var answered: TimeInterval?
        var serverMs: Double?
        var checked: TimeInterval?
    }

    /// Reads kept while they wait for a card; older ones are forgotten.
    static let keptReads = 64

    private var keys: [TimeInterval] = []
    private var reads: [Read] = []
    private var nextId = 1

    static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    mutating func keyArrived(at time: TimeInterval) {
        keys.append(time)
    }

    /// A read of the field begins, taking the keys that arrived before it.
    mutating func readBegan(at time: TimeInterval) -> Int {
        let id = nextId
        nextId += 1
        reads.append(Read(id: id, keys: keys, began: time))
        keys = []
        if reads.count > Self.keptReads { reads.removeFirst(reads.count - Self.keptReads) }
        return id
    }

    mutating func readFinished(_ id: Int?, at time: TimeInterval) { update(id) { $0.finished = time } }
    mutating func asked(_ id: Int?, at time: TimeInterval) { update(id) { $0.asked = time } }
    mutating func answered(_ id: Int?, at time: TimeInterval, serverMs: Double?) {
        update(id) { read in
            read.answered = time
            read.serverMs = serverMs
        }
    }
    mutating func checked(_ id: Int?, at time: TimeInterval) { update(id) { $0.checked = time } }

    /// The card shows the field as read `id` found it. Every key read by then
    /// is timed, and forgotten.
    mutating func shown(_ id: Int?, at time: TimeInterval, path: Path) -> [Sample] {
        guard let id, let answering = reads.first(where: { $0.id == id }) else { return [] }
        let done = reads.filter { $0.id <= id }
        reads.removeAll { $0.id <= id }
        return done.flatMap { own in
            own.keys.map { key in Self.sample(key: key, own: own, answering: answering, shown: time, path: path) }
        }
    }

    /// The card closed: the keys waiting for it are not timed.
    mutating func cleared() {
        keys = []
        reads = []
    }

    private mutating func update(_ id: Int?, _ change: (inout Read) -> Void) {
        guard let id, let index = reads.firstIndex(where: { $0.id == id }) else { return }
        change(&reads[index])
    }

    private static func sample(key: TimeInterval, own: Read, answering read: Read, shown: TimeInterval,
                               path: Path) -> Sample {
        var steps: [Step: Double] = [:]
        var last = key
        func step(_ name: Step, until time: TimeInterval?) {
            guard let time, time >= last else { return }
            steps[name] = (time - last) * 1000
            last = time
        }
        step(.wait, until: own.began)
        if own.id != read.id { step(.overtaken, until: read.began) }
        step(.read, until: read.finished)
        if path == .answer || path == .shadow {
            step(.queue, until: read.asked)
            if let answered = read.answered, answered >= last {
                let trip = (answered - last) * 1000
                let server = min(trip, max(0, read.serverMs ?? 0))
                steps[.server] = server
                steps[.transport] = trip - server
                last = answered
            }
            step(.check, until: read.checked)
        }
        step(.draw, until: shown)
        return Sample(total: max(0, shown - key) * 1000, steps: steps, path: path)
    }
}

/// The newest keystroke timings of one app, read as percentiles.
struct LatencySummary {
    static let kept = 500

    private(set) var samples: [KeystrokeTiming.Sample] = []
    /// Every timing ever added, the forgotten ones included.
    private(set) var added = 0

    var count: Int { samples.count }

    mutating func add(_ sample: KeystrokeTiming.Sample) {
        added += 1
        samples.append(sample)
        if samples.count > Self.kept { samples.removeFirst(samples.count - Self.kept) }
    }

    /// The total's percentile, or one step's among the timings that had it, by nearest rank.
    func percentile(_ fraction: Double, of step: KeystrokeTiming.Step? = nil) -> Double? {
        let values = samples.compactMap { sample in step.map { sample.steps[$0] } ?? sample.total }.sorted()
        guard !values.isEmpty else { return nil }
        let rank = Int((fraction * Double(values.count)).rounded(.up))
        return values[min(values.count, max(1, rank)) - 1]
    }

    /// "n 120 · p50 38 p95 92 ms · answer 70% typedAhead 30% · wait 40/100 read 6/20 ..."
    var line: String {
        func ms(_ value: Double?) -> String { value.map { String(format: "%.0f", $0) } ?? "-" }
        let paths = Dictionary(grouping: samples, by: \.path)
            .sorted { $0.value.count > $1.value.count }
            .map { "\($0.key.rawValue) \(Int((Double($0.value.count) / Double(max(1, count)) * 100).rounded()))%" }
            .joined(separator: " ")
        let steps = KeystrokeTiming.Step.allCases.compactMap { step -> String? in
            guard let median = percentile(0.5, of: step) else { return nil }
            return "\(step.rawValue) \(ms(median))/\(ms(percentile(0.95, of: step)))"
        }.joined(separator: " ")
        return "n \(count) · p50 \(ms(percentile(0.5))) p95 \(ms(percentile(0.95))) ms · \(paths) · p50/p95 \(steps)"
    }
}
