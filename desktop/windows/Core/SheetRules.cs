using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

/// <summary>A block of cells: rows by their number in the sheet, columns from 0. Mirrors SheetRange.</summary>
public readonly record struct SheetRange
{
    public int Top { get; }
    public int Bottom { get; }
    public int Left { get; }
    public int Right { get; }

    public SheetRange(int top, int bottom, int left, int right) =>
        (Top, Bottom, Left, Right) = (Math.Min(top, bottom), Math.Max(top, bottom), Math.Min(left, right), Math.Max(left, right));

    public bool Contains(int row, int column) => row >= Top && row <= Bottom && column >= Left && column <= Right;
    public string A1
    {
        get
        {
            var start = PredictionParser.ColumnName(Left) + Top;
            return Top == Bottom && Left == Right ? start : $"{start}:{PredictionParser.ColumnName(Right)}{Bottom}";
        }
    }
}

public sealed record SheetDocument(string Name, string? Sheet, string[] Sheets, string[] Columns, (int Number, string[] Cells)[] Rows,
    int? HeaderRow, SheetRange? Selection, bool Truncated, string? Unavailable)
{
    private readonly Dictionary<int, int> indexes = Rows.Select((row, index) => (row.Number, index)).GroupBy(pair => pair.Number).ToDictionary(group => group.Key, group => group.First().index);

    public static SheetDocument? Parse(JsonElement root)
    {
        var json = root.Get("document");
        if (json.Str("name") is not { } name) return null;
        var rows = json.Items("rows").Where(row => row.Int("number") != null).Select(row => (row.Int("number")!.Value,
            row.Get("cells").ValueKind == JsonValueKind.Array ? row.Get("cells").EnumerateArray().Select(cell => cell.ToString()).ToArray() : [])).ToArray();
        var range = json.Get("selection");
        return new(name, json.Str("sheet"), json.Strings("sheets"), json.Strings("columns"), rows, json.Int("headerRow"),
            range.Int("top") is { } top && range.Int("bottom") is { } bottom && range.Int("left") is { } left && range.Int("right") is { } right ? new SheetRange(top, bottom, left, right) : null,
            json.Bool("truncated") == true, json.Str("unavailable"));
    }

    public int IndexOf(int row) => indexes.TryGetValue(row, out var index) ? index : -1;
    public string Cell(int row, int column) => IndexOf(row) is >= 0 and var index && column >= 0 && column < Rows[index].Cells.Length ? Rows[index].Cells[column] : "";

    /// <summary>(Costs.xlsx, Q3!B4:C9, E2)</summary>
    public string Citation(IReadOnlyList<SheetRange> highlights)
    {
        var places = highlights.Select(range => range.A1).ToArray();
        if (Sheet != null && places.Length > 0)
            places[0] = (Regex.IsMatch(Sheet, "^[A-Za-z_][A-Za-z0-9_.]*$") ? Sheet : $"'{Sheet.Replace("'", "''")}'") + "!" + places[0];
        return $"({string.Join(", ", places.Prepend(Name))})";
    }

    /// <summary>The highlighted cells as one table, without the rows and columns between them.</summary>
    public (string[][] Cells, bool Headed) Table(IReadOnlyList<SheetRange> highlights, bool headers)
    {
        bool Covered(int row, int column) => highlights.Any(range => range.Contains(row, column));
        bool Filled(int row, int column) => Covered(row, column) && Cell(row, column).Length > 0;
        var touched = highlights.SelectMany(range => Enumerable.Range(range.Left, range.Right - range.Left + 1)).Distinct().Order().ToArray();
        var rows = Rows.Select(row => row.Number).Where(row => touched.Any(column => Filled(row, column))).ToArray();
        var columns = touched.Where(column => rows.Any(row => Filled(row, column))).ToArray();
        var cells = rows.Select(row => columns.Select(column => headers && row == HeaderRow || Covered(row, column) ? Cell(row, column) : "").ToArray()).ToList();
        var adds = headers && columns.Length > 0 && HeaderRow is { } header && !rows.Contains(header);
        if (adds) cells.Insert(0, columns.Select(column => Cell(HeaderRow!.Value, column)).ToArray());
        return ([.. cells], adds || rows.Length > 0 && rows[0] == HeaderRow);
    }

    public static bool IsNumber(string text) => text == "-" || Regex.IsMatch(text, @"^[-+(]?[$€£¥]?\s*\d[\d,.\s]*%?\)?$");

    /// <summary>The typed words the picture replaces: the ones that found the sheet, or the last word.</summary>
    public static CompletionReplacement? TypedTrigger(CompletionReplacement? replacement, string before)
    {
        if (replacement is { TypedText.Length: > 0 } && replacement.Start >= 0 && replacement.Start + replacement.ExpectedText.Length == before.Length &&
            CompletionTransaction.Equivalent(before.AsSpan(replacement.Start), replacement.ExpectedText) &&
            CompletionReplacement.Capture(replacement.Start, before.Length - replacement.PreservedSuffix.Length, before) is { } captured) return captured;
        var start = before.Length;
        while (start > 0 && !char.IsWhiteSpace(before[start - 1])) start--;
        return start < before.Length ? CompletionReplacement.Capture(start, before.Length, before) : null;
    }
}

/// <summary>The highlights in the order they were made. Ctrl+Z takes back the latest.</summary>
public sealed record SheetHighlights
{
    public IReadOnlyList<SheetRange> Ranges { get; private init; } = [];
    private IReadOnlyList<SheetRange> Undone { get; init; } = [];

    public SheetHighlights Add(SheetRange range) => new() { Ranges = [.. Ranges, range] };
    public SheetHighlights ReplaceLatest(SheetRange range) => Ranges.Count == 0 ? Add(range) : this with { Ranges = [.. Ranges.SkipLast(1), range] };
    public SheetHighlights Undo() => Ranges.Count == 0 ? this : new() { Ranges = [.. Ranges.SkipLast(1)], Undone = [.. Undone, Ranges[^1]] };
    public SheetHighlights Redo() => Undone.Count == 0 ? this : new() { Ranges = [.. Ranges, Undone[^1]], Undone = [.. Undone.SkipLast(1)] };

    public SheetHighlights Move(int columns, int rows, bool extending, SheetDocument document)
    {
        if (document.Rows.Length == 0) return this;
        if (Ranges.Count == 0) return Add(new(document.Rows[0].Number, document.Rows[0].Number, 0, 0));
        var latest = Ranges[^1];
        int Column(int value) => Math.Clamp(value + columns, 0, Math.Max(0, document.Columns.Length - 1));
        int Row(int number) => document.IndexOf(number) is >= 0 and var index ? document.Rows[Math.Clamp(index + rows, 0, document.Rows.Length - 1)].Number : number;
        if (extending) return ReplaceLatest(new(latest.Top, Row(latest.Bottom), latest.Left, Column(latest.Right)));
        int top = Row(latest.Top), left = Column(latest.Left);
        return ReplaceLatest(new(top, top, left, left));
    }
}
