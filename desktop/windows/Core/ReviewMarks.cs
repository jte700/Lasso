using System;
using System.Collections.Generic;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>A review waiting in a directory, with its place among the directory's reviews, which picks its colour.</summary>
public sealed record ReviewMark(InboxItem Item, int Color) { public string Title => Item.IsRequest ? Item.Title : "Edits to approve"; }

/// <summary>Which reviews wait in each directory, folder and file. Mirrors LoopReviewMarks.</summary>
public sealed class ReviewMarks
{
    public static readonly ReviewMarks Empty = new([]);
    private readonly Dictionary<string, List<ReviewMark>> places = [];

    public ReviewMarks(IEnumerable<InboxItem> items)
    {
        // The folder's own review first, then those asked for by name, by number.
        foreach (var group in items.Where(item => item.IsWaiting && item.Paths.Length > 0).GroupBy(item => item.DirectoryId))
        {
            var marks = group.OrderBy(item => item.IsRequest ? 1 : 0).ThenBy(item => item.Number ?? 0).Select((item, index) => new ReviewMark(item, index));
            foreach (var mark in marks)
            {
                var touched = new HashSet<string> { "" };
                foreach (var path in mark.Item.Paths)
                    for (var part = path; touched.Add(part) && part.LastIndexOf('/') is > 0 and var slash;) part = part[..slash];
                foreach (var path in touched) { var key = group.Key + "\n" + path; if (!places.TryGetValue(key, out var list)) places[key] = list = []; list.Add(mark); }
            }
        }
    }

    /// <summary>The reviews that hold a file, or something inside a folder; an empty path is the whole directory.</summary>
    public IReadOnlyList<ReviewMark> At(string directory, string path = "") => places.TryGetValue(directory + "\n" + path, out var list) ? list : [];
}

/// <summary>A review's files as a tree of folders, with what is needed to draw the lines beside them. Mirrors LoopReviewTree.</summary>
public static class ReviewTree
{
    /// <param name="Continues">For each folder above, whether it has more below, so its line runs past this row.</param>
    public sealed record Row(string Path, string Name, bool IsFolder, int Depth, bool IsLast, bool[] Continues);
    private sealed class Node { internal readonly Dictionary<string, Node> Folders = []; internal readonly List<string> Files = []; }

    public static List<Row> Rows(IEnumerable<string> paths)
    {
        var root = new Node();
        foreach (var path in paths.Distinct())
        {
            var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length == 0) continue;
            var node = root;
            foreach (var folder in parts[..^1]) { if (!node.Folders.TryGetValue(folder, out var inner)) node.Folders[folder] = inner = new(); node = inner; }
            node.Files.Add(parts[^1]);
        }
        var rows = new List<Row>();
        Walk(root, "", 0, []);
        return rows;

        void Walk(Node node, string prefix, int depth, bool[] continues)
        {
            var entries = node.Folders.Keys.OrderBy(name => name, LoopFormat.Natural).Select(name => (Name: name, Folder: true)).Concat(node.Files.OrderBy(name => name, LoopFormat.Natural).Select(name => (Name: name, Folder: false))).ToArray();
            for (var index = 0; index < entries.Length; index++)
            {
                var last = index == entries.Length - 1;
                var path = prefix.Length == 0 ? entries[index].Name : prefix + "/" + entries[index].Name;
                rows.Add(new(path, entries[index].Name, entries[index].Folder, depth, last, continues));
                if (entries[index].Folder) Walk(node.Folders[entries[index].Name], path, depth + 1, [.. continues, !last]);
            }
        }
    }
}
