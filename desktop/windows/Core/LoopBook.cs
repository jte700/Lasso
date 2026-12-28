using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace Lasso.Windows.Core;

/// <summary>Where in a source a citation points. Mirrors LoopAnchor.</summary>
public sealed record LoopAnchor(string? Sheet, int? Row, int? Column, string? RowKey, int? Page, int? Line, string? Element, int? Slide)
{
    public static LoopAnchor? Read(JsonElement value) => !value.IsObject() ? null : new(value.Str("sheet"), value.Int("rowIndex"), value.Int("columnIndex"), value.Str("rowKey"),
        value.Int("pageNumber") ?? value.Int("page"), value.Int("line") ?? value.Int("lineStart"), value.Str("elementId"), value.Int("slideNumber"));
}

public sealed record LoopCellPlace(int Sheet, string SheetName, int Number, int? Column)
{
    /// <summary>B7, when a cell is cited and not a whole row.</summary>
    public string? Name => Column is { } column ? PredictionParser.ColumnName(column) + Number : null;
}

/// <summary>A workbook's sheets at one version, with the cells that version changed. Mirrors LoopWorkbook.</summary>
public sealed record LoopBook(LoopBook.Page[] Sheets, string? Version, (string Id, DateTimeOffset? At, bool Kept)[] Versions, LoopBook.Change[] Changes)
{
    public sealed record Page(string Name, SheetDocument Cells);
    public sealed record Change(string? Sheet, int Row, int Column, string? Before, DateTimeOffset? At)
    {
        public string Words => $"was {(string.IsNullOrEmpty(Before) ? "empty" : Before)}" + (At == null ? "" : " · " + LoopFormat.Full(At));
    }

    public static LoopBook? Read(JsonElement json, string name)
    {
        var sheets = json.Items("sheets").Select(sheet =>
        {
            var numbers = sheet.Get("rowNumbers").ValueKind == JsonValueKind.Array ? sheet.Get("rowNumbers").EnumerateArray().Select(number => number.GetInt32()).ToArray() : [];
            var rows = sheet.Get("rows").ValueKind == JsonValueKind.Array ? sheet.Get("rows").EnumerateArray().Select((row, index) => (index < numbers.Length ? numbers[index] : index + 1, row.EnumerateArray().Select(cell => cell.ToString()).ToArray())).ToArray() : [];
            var title = sheet.Str("name") ?? "Sheet";
            return new Page(title, new(name, title, [], Enumerable.Range(0, sheet.Int("columns") ?? 0).Select(PredictionParser.ColumnName).ToArray(), rows, null, null, sheet.Bool("truncated") == true, null));
        }).ToArray();
        return sheets.Length == 0 ? null : new(sheets, json.Str("version"),
            json.Items("versions").Select(version => (version.Str("snapshotId") ?? "", version.When("at"), version.Bool("available") != false)).ToArray(),
            json.Items("changes").Where(change => change.Int("row") != null && change.Int("column") != null).Select(change => new Change(change.Str("sheet"), change.Int("row")!.Value, change.Int("column")!.Value, change.Str("beforeDisplay") ?? change.Str("before"), change.When("changedAt"))).ToArray());
    }

    public Dictionary<(int Row, int Column), Change> ChangedOn(int sheet) => Changes.Where(change => change.Sheet == Sheets[sheet].Name || change.Sheet == null && sheet == 0)
        .GroupBy(change => (change.Row, change.Column)).ToDictionary(group => group.Key, group => group.Last());

    /// <summary>The cited cell, found by its row's key when rows have moved. A sheet that is gone is not guessed at.</summary>
    public LoopCellPlace? Place(LoopAnchor? anchor)
    {
        if (anchor == null || anchor.Row == null && anchor.RowKey == null) return null;
        var index = anchor.Sheet == null ? 0 : Array.FindIndex(Sheets, sheet => sheet.Name == anchor.Sheet);
        if (index < 0) return null;
        var rows = Sheets[index].Cells.Rows;
        var key = anchor.RowKey?.Trim();
        bool Holds(int row) => string.IsNullOrEmpty(key) || rows[row].Cells.Any(cell => string.Equals(cell.Trim(), key, StringComparison.OrdinalIgnoreCase));
        int? recorded = anchor.Row is { } at && at >= 0 && at < rows.Length ? at : null;
        int? row = recorded is { } kept && Holds(kept) ? kept : key != null && Enumerable.Range(0, rows.Length).Where(Holds).Cast<int?>().FirstOrDefault() is { } moved ? moved : recorded;
        return row is not { } found ? null : new(index, Sheets[index].Name, rows[found].Number, anchor.Column is { } column && column >= 0 && column < Sheets[index].Cells.Columns.Length ? column : null);
    }
}

/// <summary>A passage the shown version changed, tinted where it stands with what it said before. Mirrors LoopPassageChange.</summary>
public sealed record LoopPassage(int? Page, int? Start, int? End, string? Before, string? After, DateTimeOffset? At)
{
    private const int Quoted = 160;
    public static LoopPassage Read(JsonElement value) => new(value.Int("pageNumber"), value.Int("start"), value.Int("end"), value.Str("before"), value.Str("after"), value.When("changedAt"));
    public string Words
    {
        get
        {
            var before = Before ?? "";
            var said = before.Length > Quoted ? before[..(Quoted - 1)] + "…" : before;
            return (said.Length == 0 ? "was empty" : $"was “{said}”") + (At == null ? "" : " · " + LoopFormat.Full(At));
        }
    }

    private static string Letters(string text) => string.Join(' ', System.Text.RegularExpressions.Regex.Split(text.ToLowerInvariant(), @"[^\p{L}\p{N}]+").Where(word => word.Length > 0));

    /// <summary>Where it stands in the text: as recorded, or the only place that says it.</summary>
    public TextRange? In(string text)
    {
        if (string.IsNullOrEmpty(After)) return null;
        if (Start is { } start && End is { } end && start >= 0 && start < end && end <= text.Length && Letters(text[start..end]) == Letters(After)) return new(start, end);
        var first = text.IndexOf(After, StringComparison.Ordinal);
        return first >= 0 && text.IndexOf(After, first + 1, StringComparison.Ordinal) < 0 ? new(first, first + After.Length) : null;
    }
}

/// <summary>A solid's triangles, read from the formats 3D printers and scanners write.</summary>
public sealed record LoopMesh(double[] Points, int[] Corners)
{
    private const int Most = 6_000_000;

    public static LoopMesh? Read(byte[] bytes, string extension)
    {
        try { return extension switch { "stl" => Stl(bytes), "obj" => Obj(bytes), "ply" => Ply(bytes), _ => null } is { Corners.Length: > 0 } mesh && mesh.Points.All(double.IsFinite) ? mesh : null; }
        catch (Exception error) when (error is FormatException or IndexOutOfRangeException or ArgumentException or OverflowException) { return null; }
    }

    private static double Number(string text) => double.Parse(text, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture);
    private static string[] Parts(string line) => line.Split([' ', '\t', '\r'], StringSplitOptions.RemoveEmptyEntries);
    private static LoopMesh Loose(List<double> points) => new([.. points], [.. Enumerable.Range(0, points.Count / 3)]);

    private static LoopMesh Stl(byte[] bytes)
    {
        var points = new List<double>();
        var count = bytes.Length >= 84 ? BitConverter.ToUInt32(bytes, 80) : 0;
        if (count > 0 && 84 + 50L * count <= bytes.Length)
        {
            if (count * 9L > Most * 3L) return new([], []);
            for (var face = 0; face < count; face++)
                for (var value = 0; value < 9; value++) points.Add(BitConverter.ToSingle(bytes, 84 + face * 50 + 12 + value * 4));
            return Loose(points);
        }
        foreach (var line in Lines(bytes)) if (Parts(line) is ["vertex", var x, var y, var z]) points.AddRange([Number(x), Number(y), Number(z)]);
        return Loose(points);
    }

    private static IEnumerable<string> Lines(byte[] bytes) { using var reader = new System.IO.StreamReader(new System.IO.MemoryStream(bytes)); while (reader.ReadLine() is { } line) yield return line; }

    private static LoopMesh Obj(byte[] bytes)
    {
        var points = new List<double>();
        var corners = new List<int>();
        foreach (var line in Lines(bytes))
        {
            if (corners.Count > Most) break;
            var parts = Parts(line);
            if (parts.Length >= 4 && parts[0] == "v") points.AddRange([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
            else if (parts.Length >= 4 && parts[0] == "f")
            {
                var face = parts.Skip(1).Select(part => int.Parse(part.Split('/')[0], System.Globalization.CultureInfo.InvariantCulture)).Select(index => index < 0 ? points.Count / 3 + index : index - 1).ToArray();
                if (face.Any(index => index < 0 || index >= points.Count / 3)) continue;
                for (var i = 1; i + 1 < face.Length; i++) corners.AddRange([face[0], face[i], face[i + 1]]);
            }
        }
        return new([.. points], [.. corners]);
    }

    private static LoopMesh Ply(byte[] bytes)
    {
        var head = System.Text.Encoding.ASCII.GetString(bytes, 0, Math.Min(bytes.Length, 65_536));
        var body = head.IndexOf("end_header", StringComparison.Ordinal);
        if (!head.StartsWith("ply", StringComparison.Ordinal) || body < 0) return new([], []);
        body = head.IndexOf('\n', body) + 1;
        var lines = head[..body].Split('\n').Select(Parts).ToArray();
        var format = lines.First(line => line is ["format", ..])[1];
        var elements = new List<(string Name, int Count, List<string[]> Fields)>();
        foreach (var line in lines)
            if (line is ["element", var name, var count]) elements.Add((name, int.Parse(count), []));
            else if (line is ["property", ..]) elements[^1].Fields.Add(line);
        var points = new List<double>();
        var corners = new List<int>();
        using var text = format == "ascii" ? Lines(bytes[body..]).SelectMany(Parts).GetEnumerator() : null;
        var at = body;
        double Next(string type)
        {
            if (text != null) return text.MoveNext() ? Number(text.Current) : throw new FormatException();
            var size = type switch { "char" or "uchar" or "int8" or "uint8" => 1, "short" or "ushort" or "int16" or "uint16" => 2, "double" or "float64" => 8, _ => 4 };
            var piece = bytes[at..(at + size)];
            at += size;
            if (format == "binary_big_endian") Array.Reverse(piece);
            return type switch
            {
                "char" or "int8" => (sbyte)piece[0], "uchar" or "uint8" => piece[0], "short" or "int16" => BitConverter.ToInt16(piece), "ushort" or "uint16" => BitConverter.ToUInt16(piece),
                "int" or "int32" => BitConverter.ToInt32(piece), "uint" or "uint32" => BitConverter.ToUInt32(piece), "double" or "float64" => BitConverter.ToDouble(piece), _ => BitConverter.ToSingle(piece),
            };
        }
        foreach (var (name, count, fields) in elements)
            for (var i = 0; i < count && corners.Count <= Most; i++)
            {
                double x = 0, y = 0, z = 0;
                foreach (var field in fields)
                {
                    if (field[1] == "list")
                    {
                        var face = new int[Math.Clamp((int)Next(field[2]), 0, 10_000)];
                        for (var corner = 0; corner < face.Length; corner++) face[corner] = (int)Next(field[3]);
                        if (name != "face" || field[4] is not ("vertex_indices" or "vertex_index") || face.Any(index => index < 0 || index >= points.Count / 3)) continue;
                        for (var corner = 1; corner + 1 < face.Length; corner++) corners.AddRange([face[0], face[corner], face[corner + 1]]);
                        continue;
                    }
                    var value = Next(field[1]);
                    if (field[2] == "x") x = value; else if (field[2] == "y") y = value; else if (field[2] == "z") z = value;
                }
                if (name == "vertex") points.AddRange([x, y, z]);
            }
        return new([.. points], [.. corners]);
    }
}
