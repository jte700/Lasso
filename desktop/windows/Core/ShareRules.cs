using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace Lasso.Windows.Core;

public enum ShareScope { Document, Indexed, Redacted, Marked }
public enum ShareSourceKind { Table, Cad, Presentation, Writing, Video, Image, Drawing, Other }

/// <summary>What of a source can be shared, by its kind. Mirrors ShareAccessScope and ShareSourceKind.</summary>
public static class ShareScopes
{
    public static ShareSourceKind KindOf(string filename) => System.IO.Path.GetExtension(filename).ToLowerInvariant() switch
    {
        ".step" or ".stp" => ShareSourceKind.Cad, ".pptx" => ShareSourceKind.Presentation, ".mov" or ".mp4" or ".m4v" => ShareSourceKind.Video,
        ".pdf" or ".docx" or ".txt" or ".tex" or ".bib" or ".ris" or ".enw" or ".nbib" or ".log" or ".md" or ".mdx" or ".qmd" or ".rmd" or ".rst" => ShareSourceKind.Writing,
        ".png" or ".jpg" or ".jpeg" or ".gif" or ".webp" or ".tif" or ".tiff" or ".svg" => ShareSourceKind.Image, ".dxf" or ".ifc" => ShareSourceKind.Drawing,
        ".xlsx" or ".xlsm" or ".xls" or ".csv" or ".tsv" => ShareSourceKind.Table, _ => ShareSourceKind.Other,
    };

    public static bool IsMarkable(string filename) => System.IO.Path.GetExtension(filename).ToLowerInvariant() is ".pdf" or ".docx" or ".pptx";

    public static ShareScope[] Offered(string filename, bool hasCitedPart)
    {
        ShareScope[] scopes = KindOf(filename) switch
        {
            ShareSourceKind.Video => [ShareScope.Document],
            ShareSourceKind.Image or ShareSourceKind.Drawing or ShareSourceKind.Writing => [ShareScope.Document, ShareScope.Redacted],
            ShareSourceKind.Cad or ShareSourceKind.Presentation => hasCitedPart ? [ShareScope.Document, ShareScope.Indexed] : [ShareScope.Document],
            _ => [ShareScope.Document, ShareScope.Indexed, ShareScope.Redacted],
        };
        return IsMarkable(filename) ? [.. scopes, ShareScope.Marked] : scopes;
    }

    public static ShareScope Default(string filename) =>
        KindOf(filename) is ShareSourceKind.Writing or ShareSourceKind.Video or ShareSourceKind.Image or ShareSourceKind.Drawing ? ShareScope.Document : ShareScope.Indexed;

    public static string Title(ShareScope scope, string filename) => (scope, KindOf(filename)) switch
    {
        (ShareScope.Document, ShareSourceKind.Presentation) => "Entire presentation", (ShareScope.Document, ShareSourceKind.Image) => "Entire picture", (ShareScope.Document, _) => "Entire document",
        (ShareScope.Indexed, ShareSourceKind.Presentation) => "Cited slide only", (ShareScope.Indexed, _) => "Cited part only",
        (ShareScope.Redacted, _) => "Select & redact", _ => "Mark up",
    };
}

/// <summary>One covered cell, block or area. Areas are parts of 0 to 1 from the top left.</summary>
public sealed record ShareMask(string Kind, bool Blank)
{
    public int Sheet { get; init; }
    public int Row { get; init; }
    public int Column { get; init; }
    public int Block { get; init; }
    public int Page { get; init; }
    public double X { get; init; }
    public double Y { get; init; }
    public double Width { get; init; }
    public double Height { get; init; }

    public string Key => Kind switch
    {
        "CELL" => $"cell:{Sheet}:{Row}:{Column}", "BLOCK" => $"block:{Block}",
        _ => string.Create(CultureInfo.InvariantCulture, $"{Kind}:{Page}:{X:F8}:{Y:F8}:{Width:F8}:{Height:F8}"),
    };

    public object Payload
    {
        get
        {
            var effect = Blank ? "BLANK" : "BLUR";
            return Kind switch
            {
                "CELL" => new { kind = Kind, effect, sheet = Sheet, row = Row, column = Column }, "BLOCK" => new { kind = Kind, effect, block = Block },
                "PDF" => new { kind = Kind, effect, page = Page, x = X, y = Y, width = Width, height = Height }, _ => new { kind = Kind, effect, x = X, y = Y, width = Width, height = Height },
            };
        }
    }

    /// <summary>An area kept inside its page, or null for one too small to mean anything.</summary>
    public static ShareMask? Area(string kind, bool blank, double left, double top, double right, double bottom, int page = 0)
    {
        double x = Math.Clamp(Math.Min(left, right), 0, 1), y = Math.Clamp(Math.Min(top, bottom), 0, 1);
        double width = Math.Min(Math.Abs(Math.Clamp(right, 0, 1) - Math.Clamp(left, 0, 1)), 1 - x), height = Math.Min(Math.Abs(Math.Clamp(bottom, 0, 1) - Math.Clamp(top, 0, 1)), 1 - y);
        // Adding a rounded size back to its corner may pass 1 by a hair, which the server refuses.
        while (x + width > 1) width = Math.BitDecrement(width);
        while (y + height > 1) height = Math.BitDecrement(height);
        return width <= 0 || height <= 0 ? null : new(kind, blank) { Page = page, X = x, Y = y, Width = width, Height = height };
    }

    public bool Contains(double x, double y) => x >= X && x <= X + Width && y >= Y && y <= Y + Height;
}

/// <summary>Edits that Ctrl+Z takes back one at a time.</summary>
public sealed class EditHistory<T>(T start) where T : class
{
    private const int Kept = 100;
    private readonly List<T> undone = [], done = [];
    public T Current { get; private set; } = start;
    public bool CanUndo => done.Count > 0;
    public bool CanRedo => undone.Count > 0;

    public void Change(T next, T? from = null)
    {
        done.Add(from ?? Current);
        if (done.Count > Kept) done.RemoveAt(0);
        undone.Clear();
        Current = next;
    }

    /// <summary>What a drag shows while it is under way. It becomes one edit when it ends.</summary>
    public void Preview(T value) => Current = value;
    public bool Undo() => Step(done, undone);
    public bool Redo() => Step(undone, done);
    private bool Step(List<T> from, List<T> to)
    {
        if (from.Count == 0) return false;
        to.Add(Current);
        Current = from[^1];
        from.RemoveAt(from.Count - 1);
        return true;
    }
}

/// <summary>A drag over cells or blocks: it covers them all, or uncovers them all when it began on a covered one.</summary>
public sealed class MaskDrag(ShareMask anchor, IReadOnlyDictionary<string, ShareMask> before)
{
    public IReadOnlyDictionary<string, ShareMask> Before => before;
    private readonly bool adds = !before.ContainsKey(anchor.Key);

    public IReadOnlyDictionary<string, ShareMask> Through(int row, int column)
    {
        var masks = new Dictionary<string, ShareMask>(before);
        void Set(ShareMask mask) { if (adds) masks[mask.Key] = mask; else masks.Remove(mask.Key); }
        if (anchor.Kind == "BLOCK") for (var block = Math.Min(anchor.Block, row); block <= Math.Max(anchor.Block, row); block++) Set(anchor with { Block = block });
        else
            for (var r = Math.Min(anchor.Row, row); r <= Math.Max(anchor.Row, row); r++)
                for (var c = Math.Min(anchor.Column, column); c <= Math.Max(anchor.Column, column); c++) Set(anchor with { Row = r, Column = c });
        return masks;
    }
}

public sealed record KeyLine(int Line, string Kind);

/// <summary>Says which lines look like keys or passwords before they are shared. Mirrors ShareKeyWarning.</summary>
public static class KeyWarning
{
    private const int Named = 3;

    public static string? Text(IReadOnlyList<KeyLine> lines)
    {
        if (lines.Count == 0) return null;
        var kind = lines[0].Kind;
        if (lines.Count == 1) return $"Line {lines[0].Line} looks like it holds {("aeiou".Contains(char.ToLowerInvariant(kind[0])) ? "an" : "a")} {kind}.";
        var what = lines.Select(line => line.Kind).Distinct().Count() == 1 ? kind + "s" : "keys or passwords";
        var named = lines.Take(Named).Select(line => line.Line.ToString(CultureInfo.InvariantCulture)).ToArray();
        var rest = lines.Count - named.Length;
        var numbers = rest > 0 ? $"{string.Join(", ", named)} and {rest} more" : $"{string.Join(", ", named[..^1])} and {named[^1]}";
        return $"Lines {numbers} look like they hold {what}.";
    }

    /// <summary>What the footer says for a way of sharing, or null when nothing needs saying.</summary>
    public static string? For(ShareDocument? document, ShareScope scope, IEnumerable<ShareMask> masks)
    {
        if (document is not { KeyLines.Length: > 0 } || scope == ShareScope.Indexed) return null;
        var lines = document.KeyLines;
        if (scope != ShareScope.Redacted) return $"{Text(lines)} Choose Select & redact to cover {(lines.Length == 1 ? "it" : "them")}.";
        if (!document.Code) return Text(lines) + (lines.Length == 1 ? " Check it is covered." : " Check they are covered.");
        var covered = masks.Where(mask => mask.Kind == "BLOCK").Select(mask => mask.Block).ToHashSet();
        var left = lines.Where(line => !covered.Contains(line.Line - 1)).ToArray();
        return left.Length == 0 ? null : Text(left) + (left.Length == 1 ? " Click it to cover it." : " Click them to cover them.");
    }
}

/// <summary>A document as the composer shows it whole.</summary>
public sealed record ShareDocument(string Kind, (string Name, string[][] Rows)[] Sheets, string[] Blocks, TextBlockModel[] Styles, bool Lines, int Page, string? Reason, ModelPreview? Model, bool Code, KeyLine[] KeyLines)
{
    public static ShareDocument? Parse(JsonElement root)
    {
        var json = root.Get("document");
        if (json.Str("kind") is not { } kind) return null;
        return new(kind,
            json.Items("sheets").Select(sheet => (sheet.Str("name") ?? "Sheet", sheet.Items("rows").Select(row => row.EnumerateArray().Select(cell => cell.ToString()).ToArray()).ToArray())).ToArray(),
            json.Strings("blocks"), json.Items("styles").Select(style => new TextBlockModel(style.Str("type") ?? "paragraph", style.Str("text") ?? "", style.Int("level") ?? 0, style.Str("marker"), style.Bool("checked"))).ToArray(),
            json.Str("format") == "lines", json.Int("page") ?? 1, json.Str("reason"), ModelPreview.Parse(json.Get("model").IsObject() ? json.Get("model") : json),
            json.Str("layout") == "code", root.Items("keyLines").Where(line => line.Int("line") != null).Select(line => new KeyLine(line.Int("line")!.Value, line.Str("kind") ?? "key")).ToArray());
    }
}

public sealed record PageWord(string Text, double X, double Y, double Width, double Height)
{
    public double Right => X + Width;
    public double Bottom => Y + Height;
    public static PageWord[] Parse(JsonElement root) => root.Items("words").Where(word => word.Str("text") != null).Select(word =>
        new PageWord(word.Str("text")!, word.Num("x") ?? 0, word.Num("y") ?? 0, word.Num("width") ?? 0, word.Num("height") ?? 0)).ToArray();
}

/// <summary>Words on a page's picture: which is under the pointer, and which say a passage.</summary>
public static class PageWords
{
    private static string Letters(string text) => string.Concat(text.Normalize(NormalizationForm.FormKC).ToLowerInvariant().Where(char.IsLetterOrDigit));

    /// <summary>The first and last word of a passage, matched by letters alone, as a PDF breaks lines where its text did not.</summary>
    public static (int First, int Last)? Find(IReadOnlyList<PageWord> words, string passage)
    {
        var wanted = Letters(passage);
        if (wanted.Length < 2) return null;
        var joined = new StringBuilder();
        var ends = new int[words.Count];
        for (var i = 0; i < words.Count; i++) { joined.Append(Letters(words[i].Text)); ends[i] = joined.Length; }
        var at = joined.ToString().IndexOf(wanted, StringComparison.Ordinal);
        if (at < 0) return null;
        return (Array.FindIndex(ends, end => end > at), Array.FindIndex(ends, end => end >= at + wanted.Length));
    }

    public static bool SameLine(PageWord left, PageWord right) => Math.Abs(left.Y + left.Height / 2 - right.Y - right.Height / 2) < Math.Min(left.Height, right.Height) / 2;

    /// <summary>The word a drag has reached: the closest one on the closest line.</summary>
    public static int? Nearest(IReadOnlyList<PageWord> words, double x, double y)
    {
        int? best = null;
        var least = double.MaxValue;
        for (var i = 0; i < words.Count; i++)
        {
            var word = words[i];
            double down = Math.Max(0, Math.Max(word.Y - y, y - word.Bottom)), across = Math.Max(0, Math.Max(word.X - x, x - word.Right));
            var distance = down * 8 + across;
            if (distance < least) (least, best) = (distance, i);
        }
        return best;
    }

    /// <summary>A run of words as one bar to a line.</summary>
    public static List<PageWord> Bars(IEnumerable<PageWord> words)
    {
        var bars = new List<PageWord>();
        foreach (var word in words)
        {
            if (bars.Count > 0 && bars[^1] is var bar && SameLine(bar, word) && word.X >= bar.X)
            {
                double y = Math.Min(bar.Y, word.Y), right = Math.Max(bar.Right, word.Right), bottom = Math.Max(bar.Bottom, word.Bottom);
                bars[^1] = new(bar.Text + " " + word.Text, bar.X, y, right - bar.X, bottom - y);
            }
            else bars.Add(word);
        }
        return bars;
    }
}

/// <summary>Where a point on a page as readers see it is on the page as its file lays it out, which is what redactions and strokes are placed on.</summary>
public static class PageTurn
{
    public static (double X, double Y) ToFile(double x, double y, int rotation) => rotation switch { 90 => (y, 1 - x), 180 => (1 - x, 1 - y), 270 => (1 - y, x), _ => (x, y) };
    public static (double X, double Y) ToShown(double x, double y, int rotation) => ToFile(x, y, (360 - rotation) % 360);
}

public enum MarkTool { Pen, Marker, Highlighter }

/// <summary>A stroke drawn on a page, in parts of 0 to 1 from the page's top left.</summary>
public sealed record MarkStroke(MarkTool Tool, string Color, int Page, IReadOnlyList<(double X, double Y)> Points)
{
    public const int MostPoints = 2000;
    public static double WidthOf(MarkTool tool) => tool switch { MarkTool.Pen => 0.0032, MarkTool.Marker => 0.009, _ => 0.024 };
    public double Alpha => Tool == MarkTool.Highlighter ? 0.38 : 1;
    public object Payload => new { tool = Tool.ToString().ToUpperInvariant(), color = Color, page = Page, points = Points.SelectMany(point => new[] { Math.Round(point.X, 4), Math.Round(point.Y, 4) }).ToArray() };

    /// <param name="aspect">The page's height over its width, so distances are true on it.</param>
    public bool IsTouched(double x, double y, double aspect, double reach)
    {
        var limit = WidthOf(Tool) / 2 + reach;
        if (Points.Count == 1) return Distance((x, y), Points[0], Points[0], aspect) <= limit;
        return Points.Zip(Points.Skip(1)).Any(pair => Distance((x, y), pair.First, pair.Second, aspect) <= limit);
    }

    private static double Distance((double X, double Y) point, (double X, double Y) start, (double X, double Y) end, double aspect)
    {
        double dx = end.X - start.X, dy = (end.Y - start.Y) * aspect, px = point.X - start.X, py = (point.Y - start.Y) * aspect, length = dx * dx + dy * dy;
        var along = length == 0 ? 0 : Math.Clamp((px * dx + py * dy) / length, 0, 1);
        return Math.Sqrt(Math.Pow(px - along * dx, 2) + Math.Pow(py - along * dy, 2));
    }
}

/// <summary>Drawing on a document's pages: the tool in hand, its strokes, and their undo. Mirrors ShareMarkupSession.</summary>
public sealed class MarkupSession
{
    private const int MostStrokes = 400, MostPoints = 100_000;
    private const double Spacing = 0.0012;
    public static readonly (string Name, string Hex)[] Colors = [("Black", "#1D1D1F"), ("Red", "#E5372B"), ("Blue", "#0A84FF"), ("Green", "#28A745"), ("Yellow", "#FFD60A")];
    private readonly Dictionary<MarkTool, string> colors = new() { [MarkTool.Pen] = Colors[1].Hex, [MarkTool.Marker] = Colors[2].Hex, [MarkTool.Highlighter] = Colors[4].Hex };
    private readonly EditHistory<IReadOnlyList<MarkStroke>> history = new([]);
    private IReadOnlyList<MarkStroke>? before;
    private List<(double, double)> draft = [];
    /// <summary>Null is the eraser.</summary>
    public MarkTool? Hand { get; set; } = MarkTool.Pen;
    public MarkStroke? Draft { get; private set; }
    public IReadOnlyList<MarkStroke> Marks => history.Current;
    public string? Color => Hand is { } tool ? colors[tool] : null;
    public void Choose(string color) { Hand ??= MarkTool.Pen; colors[Hand.Value] = color; }

    public bool Begin(int page, double x, double y, double aspect, double reach)
    {
        End();
        if (Hand is { } tool && (Marks.Count >= MostStrokes || Marks.Sum(mark => mark.Points.Count) >= MostPoints)) return false;
        before = Marks;
        if (Hand is { } drawing) { draft = [(x, y)]; Draft = new(drawing, colors[drawing], page, draft); }
        else Erase(page, x, y, aspect, reach);
        return true;
    }

    public void Move(int page, double x, double y, double aspect, double reach)
    {
        if (before == null) return;
        if (Hand == null) { Erase(page, x, y, aspect, reach); return; }
        if (Draft == null || Draft.Page != page || draft.Count >= MarkStroke.MostPoints) return;
        var (lastX, lastY) = draft[^1];
        if (Math.Sqrt(Math.Pow(x - lastX, 2) + Math.Pow((y - lastY) * aspect, 2)) >= Spacing) draft.Add((x, y));
    }

    public void End()
    {
        if (before is not { } start) return;
        before = null;
        var next = Draft == null ? Marks : [.. Marks, Draft with { Points = [.. draft] }];
        Draft = null;
        if (next.Count != start.Count) history.Change(next, start);
    }

    private void Erase(int page, double x, double y, double aspect, double reach) => history.Preview(Marks.Where(mark => mark.Page != page || !mark.IsTouched(x, y, aspect, reach)).ToArray());
    public bool Undo() { End(); return history.Undo(); }
    public bool Redo() { End(); return history.Redo(); }
}

/// <summary>Moving through text a word at a time, as the arrows do in the passage picker.</summary>
public static class WordSteps
{
    private static bool InWord(char unit) => char.IsLetterOrDigit(unit) || unit is '\'' or '’' or '_' || char.IsSurrogate(unit);
    public static int Next(string text, int at) { while (at < text.Length && !InWord(text[at])) at++; while (at < text.Length && InWord(text[at])) at++; return at; }
    public static int Previous(string text, int at) { while (at > 0 && !InWord(text[at - 1])) at--; while (at > 0 && InWord(text[at - 1])) at--; return at; }

    public static TextRange Around(string text, int at)
    {
        if (text.Length == 0) return new(0, 0);
        at = Math.Clamp(at, 0, text.Length - 1);
        if (!InWord(text[at])) return new(at, at + 1);
        int start = at, end = at;
        while (start > 0 && InWord(text[start - 1])) start--;
        while (end < text.Length && InWord(text[end])) end++;
        return new(start, end);
    }
}
