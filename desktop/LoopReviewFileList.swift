// The open review's file list, from the files button beside its tabs: how
// many files are viewed, then the files grouped by what is left to do with
// them (open conversations, to review, viewed, removed). Each row is the
// file's name, its folder when it sits in one, the faces of anyone else who
// edited it and its comment count. A ticked file moves to Viewed as the next
// one opens.

import SwiftUI

struct LoopReviewFileList: View {
    @ObservedObject var model: LoopReviewModel
    let review: LoopReview
    let files: [LoopReview.File]
    /// After a file is chosen from the list.
    var chose: (() -> Void)? = nil

    /// Past this many files the list scrolls on its own, so the open file stays near it.
    private static let rowsBeforeScrolling = 14
    private static let tallest: CGFloat = 560

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            LoopReviewProgress(review: review).padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 6)
            if files.count > Self.rowsBeforeScrolling {
                ScrollView { groups }.frame(height: Self.tallest)
            } else {
                groups
            }
            if review.moreFiles > 0 {
                Text(LoopReviewWords.unlisted(listed: review.files.count, more: review.moreFiles))
                    .font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 20).padding(.top, 10)
            }
        }
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var groups: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(LoopReview.groups(files), id: \.group) { section in
                HStack(spacing: 6) {
                    Text(section.group.title).font(LoopReviewStyle.font(11.5, .medium)).foregroundStyle(LoopLook.ink3)
                    Text("\(section.files.count)").font(LoopReviewStyle.font(11.5)).foregroundStyle(LoopLook.ink3).monospacedDigit()
                }
                .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 4)
                ForEach(section.files) { file in
                    LoopReviewFileRow(file: file, chosen: file.path == model.chosenFile) {
                        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { model.chosenFile = file.path }
                        chose?()
                    }
                    .padding(.horizontal, 10)
                    .transition(.opacity)
                }
            }
        }
        .animation(.spring(response: 0.45, dampingFraction: 0.86), value: files)
    }
}

/// "2/5 viewed" and its bar, with the keys in its help.
struct LoopReviewProgress: View {
    let review: LoopReview
    var barWidth: CGFloat? = nil

    var body: some View {
        HStack(spacing: 10) {
            (Text("\(review.viewedCount)").foregroundColor(LoopLook.ink) + Text("/\(review.viewable.count) viewed").foregroundColor(LoopLook.ink3))
                .font(LoopReviewStyle.font(12.5)).monospacedDigit().fixedSize()
            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Capsule().fill(LoopLook.track)
                    Capsule().fill(LoopLook.sky)
                        .frame(width: proxy.size.width * CGFloat(review.viewedCount) / CGFloat(max(1, review.viewable.count)))
                }
            }
            .frame(width: barWidth, height: 4)
            .animation(.spring(response: 0.5, dampingFraction: 0.85), value: review.viewedCount)
        }
        .help("J and K move between files, V marks the open one viewed")
    }
}

struct LoopReviewFileRow: View {
    let file: LoopReview.File
    let chosen: Bool
    let action: () -> Void

    private var others: [LoopReviewActor] { file.editors.filter { !$0.isMe } }
    private var folder: String { (file.path as NSString).deletingLastPathComponent }

    var body: some View {
        LoopHover { hovering in
            Button(action: action) {
                HStack(spacing: 9) {
                    ZStack {
                        if file.viewed {
                            Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(LoopLook.sky)
                                .transition(.scale(scale: 0.4).combined(with: .opacity))
                        } else {
                            Image(systemName: LoopReviewTab.symbol(file.kind)).font(.system(size: 11.5)).foregroundStyle(LoopLook.ink3)
                        }
                    }
                    .frame(width: 14)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(file.name).font(LoopReviewStyle.font(13, chosen ? .medium : .regular))
                            .foregroundStyle(file.change == "removed" ? LoopLook.ink3 : chosen ? LoopLook.ink : LoopLook.ink2)
                            .strikethrough(file.change == "removed", color: LoopLook.ink3)
                            .lineLimit(1).truncationMode(.middle)
                        if !folder.isEmpty {
                            Text(folder).font(LoopReviewStyle.font(11)).foregroundStyle(LoopLook.ink3).lineLimit(1).truncationMode(.head)
                        }
                    }
                    Spacer(minLength: 4)
                    if !others.isEmpty {
                        HStack(spacing: -5) {
                            ForEach(others.prefix(2), id: \.id) { editor in
                                LoopReviewAvatar(actor: editor, size: 15).overlay(Circle().strokeBorder(LoopLook.panel, lineWidth: 1.5))
                            }
                        }
                    }
                    if file.comments > 0 {
                        HStack(spacing: 3) {
                            Image(systemName: "bubble.left").font(.system(size: 10))
                            Text("\(file.comments)").font(LoopReviewStyle.font(11.5)).monospacedDigit()
                        }
                        .foregroundStyle(LoopLook.ink3)
                    }
                }
                .padding(.horizontal, 10).frame(minHeight: 32).padding(.vertical, folder.isEmpty ? 0 : 3)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(chosen ? LoopLook.raise : hovering ? LoopLook.raise.opacity(0.5) : .clear))
                .contentShape(Rectangle())
                .animation(.spring(response: 0.35, dampingFraction: 0.75), value: file.viewed)
            }
            .buttonStyle(.plain)
            .help([file.path, LoopReviewWords.editedBy(file.editors)].compactMap { $0 }.joined(separator: "\n"))
        }
    }
}
