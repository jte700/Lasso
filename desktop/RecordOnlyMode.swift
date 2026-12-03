// Record only: Lasso records AI writing and signs Word documents, so the
// people they are sent to see which words an AI wrote, but offers no
// suggestions and indexes nothing for them. The server keeps the choice
// with the AI record's; the Mac app keeps a copy so it knows at launch,
// before the server answers, that suggestions stay off.

import Foundation

enum RecordOnlyMode {
    static let defaultsKey = "RecordOnly"
    /// Posted when record only is switched on or off.
    static let changed = Notification.Name("LassoRecordOnlyChanged")

    static var isOn: Bool { UserDefaults.standard.bool(forKey: defaultsKey) }

    /// Keeps the choice and tells the app, only when it changes.
    static func set(_ value: Bool) {
        guard value != isOn else { return }
        UserDefaults.standard.set(value, forKey: defaultsKey)
        NotificationCenter.default.post(name: changed, object: nil)
    }
}
