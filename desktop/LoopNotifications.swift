// The bell at the top right of The Loop and the list that drops from it:
// what is waiting on the person (sources that need review, folders with edits
// to approve, reviews asked for by name), with filtering, search, true
// LazyVStack virtualization for thousands of items, and persisted dismissal.

import SwiftUI

/// Category filter for the notification bell popover.
enum LoopNotificationCategory: String, CaseIterable, Identifiable {
    case all, needsReview, reviews
    var id: String { rawValue }
    var title: String {
        switch self {
        case .all: return "All"
        case .needsReview: return "Needs Review"
        case .reviews: return "Reviews"
        }
    }
}

/// One thing the bell tells of, and where a click on it goes.
struct LoopNotification: Identifiable, Equatable {
    enum Target: Equatable {
        /// A Needs Review item, opened beside its page.
        case reviewItem(LoopReviewItem)
        /// A folder's own review of the edits since it was last approved.
        case folderReview(String)
        /// A review asked for by name.
        case reviewRequest(String)
    }

    let id: String
    let icon: LoopLucide
    let tint: Color
    let title: String
    let detail: String
    /// The folder it is in, said under the detail.
    let place: String
    let target: Target

    var category: LoopNotificationCategory {
        switch target {
        case .reviewItem: return .needsReview
        case .folderReview, .reviewRequest: return .reviews
        }
    }

    /// The underlying Needs Review item ID when this notification can be dismissed.
    var dismissibleReviewId: String? {
        if case .reviewItem(let item) = target { return item.id }
        return nil
    }

    var isUnreadable: Bool {
        if case .reviewItem(let item) = target { return item.kind == "unreadable" }
        return false
    }

    /// What the bell lists, the most pressing first: sources that need review,
    /// then reviews asked for by name, then folders with edits waiting.
    static func list(store: LoopStore, reviews: LoopReviewModel) -> [LoopNotification] {
        let items = store.overview.review.map { item in
            LoopNotification(
                id: "review:" + item.id, icon: .triangleAlert, tint: LoopTheme.warning,
                title: item.path.map { ($0 as NSString).lastPathComponent } ?? store.directoryName(item.directoryId),
                detail: item.valueChangeLine ?? item.detail,
                place: LoopActivityPage.reviewKinds[item.kind] ?? "To review",
                target: .reviewItem(item))
        }
        let requests = reviews.requests.filter { $0.state == "open" }.map { request in
            LoopNotification(
                id: "request:" + request.id, icon: .fileDiff, tint: LoopLook.sky,
                title: request.title.isEmpty ? "Review #\(request.number)" : request.title,
                detail: Self.files(request.files) + Self.reviewers(request.reviewers),
                place: store.directoryName(request.directoryId),
                target: .reviewRequest(request.id))
        }
        let folders = reviews.folders.filter { $0.state == "open" && $0.files > 0 }.map { folder in
            LoopNotification(
                id: "folder:" + folder.id, icon: .history, tint: LoopLook.sage,
                title: folder.name,
                detail: Self.files(folder.files) + " edited since last approved",
                place: "Review Changes",
                target: .folderReview(folder.id))
        }
        return items + requests + folders
    }

    /// Filters notifications by category and optional search query.
    static func filter(_ notifications: [LoopNotification], category: LoopNotificationCategory, query: String) -> [LoopNotification] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return notifications.filter { item in
            if category != .all && item.category != category { return false }
            guard !trimmed.isEmpty else { return true }
            return item.title.localizedCaseInsensitiveContains(trimmed)
                || item.detail.localizedCaseInsensitiveContains(trimmed)
                || item.place.localizedCaseInsensitiveContains(trimmed)
        }
    }

    private static func files(_ count: Int) -> String { count == 1 ? "1 file" : "\(count.formatted()) files" }

    private static func reviewers(_ reviewers: [LoopReviewer]) -> String {
        guard let first = reviewers.first else { return "" }
        return reviewers.count == 1 ? " \u{00B7} for \(first.name)" : " \u{00B7} for \(first.name) and \(reviewers.count - 1) more"
    }
}

extension LoopStore {
    /// Opens the page a notification is about, with its thing chosen.
    func open(_ notification: LoopNotification) {
        switch notification.target {
        case .reviewItem(let item):
            // The section first: a new section starts with nothing chosen.
            section = .review
            selectedSourceID = item.fileId
            reviewFocus = item
        case .folderReview(let folder):
            section = .reviews
            reviews.choose(folder: folder)
        case .reviewRequest(let id):
            section = .reviews
            reviews.choose(request: id)
        }
    }
}

/// The bell, counting what it lists, and its list dropping from it on a click.
struct LoopNotificationBell: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var reviews: LoopReviewModel
    @State private var showing = false

    var body: some View {
        let notifications = store.notifications
        let extra = max(0, store.overview.effectiveReviewTotal - store.overview.review.count)
        let badgeTotal = notifications.count + extra
        LoopBell(count: badgeTotal) { showing.toggle() }
            .popover(isPresented: $showing, arrowEdge: .bottom) {
                LoopNotificationList(
                    notifications: notifications,
                    totalCount: badgeTotal,
                    truncated: store.overview.reviewTruncated == true,
                    dismissedCount: store.overview.effectiveDismissedReviewCount,
                    choose: { notification in
                        showing = false
                        store.open(notification)
                    },
                    dismiss: { ids in store.dismissReviewItems(ids) },
                    restoreDismissed: { store.restoreDismissedReviewItems() },
                    viewAllReview: {
                        showing = false
                        store.section = .review
                    })
            }
    }
}

/// The list in the bell's popover. Uses explicit height rather than `.fixedSize`
/// so `LazyVStack` virtualizes cleanly even with thousands of notifications.
struct LoopNotificationList: View {
    let notifications: [LoopNotification]
    var totalCount: Int? = nil
    var truncated: Bool = false
    var dismissedCount: Int = 0
    let choose: (LoopNotification) -> Void
    var dismiss: (([String]) -> Void)? = nil
    var restoreDismissed: (() -> Void)? = nil
    var viewAllReview: (() -> Void)? = nil

    @State private var category: LoopNotificationCategory = .all
    @State private var query = ""

    private static let width: CGFloat = 360
    private static let tallest: CGFloat = 420
    private static let rowEstimate: CGFloat = 66

    var body: some View {
        let filtered = LoopNotification.filter(notifications, category: category, query: query)
        let needsReviewCount = notifications.reduce(0) { $0 + ($1.category == .needsReview ? 1 : 0) }
        let reviewsCount = notifications.count - needsReviewCount
        let unreadableIds = notifications.compactMap { $0.isUnreadable ? $0.dismissibleReviewId : nil }
        let displayTotal = totalCount ?? notifications.count

        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Notifications").font(LoopTheme.titleFont).foregroundStyle(LoopTheme.ink)
                Spacer()
                if displayTotal > 0 {
                    Text(displayTotal.formatted()).font(LoopTheme.captionFont).monospacedDigit()
                        .foregroundStyle(LoopTheme.tertiaryInk)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 8)

            if notifications.count > 8 {
                HStack(spacing: 6) {
                    LoopLucideIcon(icon: .search, size: 12, color: LoopTheme.tertiaryInk)
                    TextField("Filter notifications\u{2026}", text: $query)
                        .textFieldStyle(.plain)
                        .font(LoopLook.font(12.5))
                        .foregroundStyle(LoopTheme.ink)
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(LoopTheme.tertiaryInk)
                        }.buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.06)))
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            }

            if !notifications.isEmpty && needsReviewCount > 0 && reviewsCount > 0 {
                HStack(spacing: 6) {
                    filterPill(.all, count: notifications.count)
                    filterPill(.needsReview, count: needsReviewCount)
                    filterPill(.reviews, count: reviewsCount)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            }

            if unreadableIds.count >= 3, let dismiss {
                HStack {
                    Text("\(unreadableIds.count.formatted()) unreadable files").font(LoopLook.font(11.5))
                        .foregroundStyle(LoopTheme.tertiaryInk)
                    Spacer()
                    Button("Dismiss all unreadable") { dismiss(unreadableIds) }
                        .buttonStyle(.plain)
                        .font(LoopLook.font(11.5, .medium))
                        .foregroundStyle(LoopLook.sky)
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 6)
            }

            if filtered.isEmpty {
                empty(noMatches: !notifications.isEmpty)
            } else {
                let listHeight = min(Self.tallest, max(Self.rowEstimate, CGFloat(filtered.count) * Self.rowEstimate + 8))
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(filtered) { notification in
                            LoopNotificationRow(
                                notification: notification,
                                onDismiss: notification.dismissibleReviewId.flatMap { reviewId in
                                    dismiss.map { fn in { fn([reviewId]) } }
                                },
                                action: { choose(notification) })
                        }
                    }
                    .padding(.horizontal, 6)
                    .padding(.bottom, 8)
                }
                .frame(height: listHeight)
            }

            if truncated || displayTotal > 50 || dismissedCount > 0 {
                Divider().overlay(Color.white.opacity(0.08))
                HStack(spacing: 10) {
                    if (truncated || displayTotal > 50), let viewAllReview {
                        Button("View all \(displayTotal.formatted()) in Needs Review") { viewAllReview() }
                            .buttonStyle(.plain)
                            .font(LoopLook.font(11.5, .medium))
                            .foregroundStyle(LoopLook.sky)
                    }
                    Spacer(minLength: 0)
                    if dismissedCount > 0, let restoreDismissed {
                        Button("Restore \(dismissedCount.formatted()) dismissed") { restoreDismissed() }
                            .buttonStyle(.plain)
                            .font(LoopLook.font(11.5))
                            .foregroundStyle(LoopTheme.tertiaryInk)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
            }
        }
        .frame(width: Self.width)
        .background(LoopLook.panel)
        .environment(\.colorScheme, .dark)
    }

    private func filterPill(_ kind: LoopNotificationCategory, count: Int) -> some View {
        let selected = category == kind
        return Button { category = kind } label: {
            Text("\(kind.title) \(count.formatted())")
                .font(LoopLook.font(11.5, selected ? .semibold : .regular))
                .foregroundStyle(selected ? LoopTheme.ink : LoopTheme.secondaryInk)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Capsule().fill(selected ? Color.white.opacity(0.14) : Color.white.opacity(0.05)))
        }
        .buttonStyle(.plain)
    }

    private func empty(noMatches: Bool) -> some View {
        VStack(spacing: 6) {
            Image(systemName: noMatches ? "magnifyingglass" : "checkmark.seal")
                .font(.system(size: 20)).foregroundStyle(LoopTheme.tertiaryInk)
            Text(noMatches ? "No matching notifications" : "You\u{2019}re all caught up")
                .font(LoopTheme.bodyFont).foregroundStyle(LoopTheme.secondaryInk)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 22)
        .padding(.bottom, 6)
    }
}

/// One notification: its icon, what it is about, where, and an optional hover dismiss button.
private struct LoopNotificationRow: View {
    let notification: LoopNotification
    let onDismiss: (() -> Void)?
    let action: () -> Void

    var body: some View {
        LoopHover { hovering in
            HStack(alignment: .top, spacing: 11) {
                Button(action: action) {
                    HStack(alignment: .top, spacing: 11) {
                        LoopLucideIcon(icon: notification.icon, size: 15, color: notification.tint)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(notification.tint.opacity(0.14)))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(notification.title).font(LoopLook.font(13, .medium)).foregroundStyle(LoopTheme.ink)
                                .lineLimit(1).truncationMode(.middle)
                            Text(notification.detail).font(LoopTheme.captionFont).foregroundStyle(LoopTheme.secondaryInk)
                                .lineLimit(2)
                            Text(notification.place).font(LoopLook.font(11)).foregroundStyle(LoopTheme.tertiaryInk)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if hovering, let onDismiss {
                    Button(action: onDismiss) {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(LoopTheme.secondaryInk)
                            .frame(width: 22, height: 22)
                            .background(Circle().fill(Color.white.opacity(0.08)))
                    }
                    .buttonStyle(.plain)
                    .help("Dismiss notification")
                    .padding(.top, 3)
                } else {
                    LoopLucideIcon(icon: .chevronRight, size: 13, color: hovering ? LoopTheme.secondaryInk : LoopTheme.tertiaryInk)
                        .padding(.top, 7)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: LoopLook.rowRadius, style: .continuous)
                .fill(hovering ? LoopTheme.cardHover : Color.clear))
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens it")
    }
}
