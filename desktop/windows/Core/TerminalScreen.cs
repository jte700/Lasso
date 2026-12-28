using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace Lasso.Windows.Core;

/// <summary>A colour of a cell: one of 256 by number, or any by red, green and blue.</summary>
public readonly record struct TerminalColor(byte Red, byte Green, byte Blue, byte? Index = null)
{
    private static readonly uint[] Named = [0x1E1E1C, 0xE06C6C, 0x8FD17F, 0xE8C26A, 0x8EC5F4, 0xC49CF2, 0x7FD4D0, 0xD9D5C8, 0x6B6A66, 0xF28B8B, 0xA8E697, 0xF5D584, 0xB0D8FA, 0xD7B6F7, 0x9EE6E2, 0xF6F4EC];
    /// <summary>The 16 named colours, tuned for a near-black ground, then the 6-level cube and the greys.</summary>
    public (byte Red, byte Green, byte Blue) Shown()
    {
        if (Index is not { } index) return (Red, Green, Blue);
        if (index < 16) return ((byte)(Named[index] >> 16), (byte)(Named[index] >> 8), (byte)Named[index]);
        if (index >= 232) { var grey = (byte)(8 + (index - 232) * 10); return (grey, grey, grey); }
        byte[] level = [0, 95, 135, 175, 215, 255];
        var cube = index - 16;
        return (level[cube / 36], level[cube / 6 % 6], level[cube % 6]);
    }
}

public readonly record struct TerminalStyle(TerminalColor? Foreground = null, TerminalColor? Background = null, bool Bold = false, bool Dim = false, bool Italic = false, bool Underline = false, bool Strike = false, bool Inverse = false);

/// <param name="Text">One character with any marks that join it; empty for the second half of a wide one.</param>
public readonly record struct TerminalCell(string Text, TerminalStyle Style, bool Wide = false)
{
    public static readonly TerminalCell Blank = new(" ", default);
}

/// <summary>
/// The screen of The Loop's terminal: what the lasso shell writes read into cells, with the rows that scroll off
/// kept above them. Mirrors LoopTerminalScreen.
/// </summary>
public sealed class TerminalScreen
{
    public const int HistoryLimit = 5000;
    private enum State { Text, Escape, Control, Command, CommandEscape }
    private readonly List<List<TerminalCell>> history = [];
    private List<List<TerminalCell>> screen;
    private readonly List<byte> bytes = [];
    private readonly StringBuilder sequence = new();
    private TerminalStyle style;
    private State state;
    private bool pendingWrap;
    private (int Row, int Column) cursor, saved;

    public int Columns { get; private set; }
    public int Rows { get; private set; }
    public (int Row, int Column) Cursor => cursor;
    public bool CursorShown { get; private set; } = true;
    /// <summary>Whether the shell asked for pastes to be marked as pastes.</summary>
    public bool BracketedPaste { get; private set; }
    /// <summary>Whether the shell is in the middle of a redraw it asked to be shown whole.</summary>
    public bool Holding { get; private set; }
    /// <summary>What the screen asks to be written back, such as where the caret is.</summary>
    public event Action<string>? Reply;
    public int HistoryCount => history.Count;
    public int Total => history.Count + screen.Count;
    public IReadOnlyList<TerminalCell> Row(int index) => index < history.Count ? history[index] : screen[index - history.Count];

    public TerminalScreen(int columns = 80, int rows = 24) { (Columns, Rows) = (Math.Max(1, columns), Math.Max(1, rows)); screen = Empty(Rows); }
    private static List<List<TerminalCell>> Empty(int rows) => Enumerable.Range(0, rows).Select(_ => new List<TerminalCell>()).ToList();

    // MARK: Reading what the shell writes

    public void Feed(ReadOnlySpan<byte> data)
    {
        foreach (var each in data) bytes.Add(each);
        // A character's bytes may straddle two reads; keep an unfinished one for the next.
        var end = bytes.Count;
        for (var back = 1; back <= Math.Min(3, bytes.Count); back++)
        {
            var last = bytes[^back];
            if ((last & 0xC0) == 0x80) continue;
            if ((last >= 0xF0 ? 4 : last >= 0xE0 ? 3 : last >= 0xC0 ? 2 : 1) > back) end = bytes.Count - back;
            break;
        }
        var text = Encoding.UTF8.GetString(bytes.ToArray(), 0, end);
        bytes.RemoveRange(0, end);
        Feed(text);
    }
    public void Feed(string text) { foreach (var rune in text.EnumerateRunes()) Take(rune); }

    private void Take(Rune rune)
    {
        var code = rune.Value;
        switch (state)
        {
            case State.Text:
                switch (code)
                {
                    case 0x1B: state = State.Escape; sequence.Clear(); break;
                    case 0x0A or 0x0B or 0x0C: LineFeed(); break;
                    case 0x0D: pendingWrap = false; cursor.Column = 0; break;
                    case 0x08: pendingWrap = false; cursor.Column = Math.Max(0, cursor.Column - 1); break;
                    case 0x09: pendingWrap = false; cursor.Column = Math.Min(Columns - 1, (cursor.Column / 8 + 1) * 8); break;
                    case < 0x20 or 0x7F: break;
                    default: Put(rune); break;
                }
                break;
            case State.Escape:
                state = code switch { '[' => State.Control, ']' => State.Command, _ => State.Text };
                if (code == '7') saved = cursor;
                else if (code == '8') (cursor, pendingWrap) = (saved, false);
                else if (code == 'M') ReverseIndex();
                else if (code == 'c') Reset();
                break;
            case State.Control:
                if (code is >= 0x40 and <= 0x7E) { state = State.Text; Control(sequence.ToString(), (char)code); }
                else { sequence.Append(rune.ToString()); if (sequence.Length > 64) state = State.Text; }
                break;
            case State.Command: if (code == 0x07) state = State.Text; else if (code == 0x1B) state = State.CommandEscape; break;
            case State.CommandEscape: state = code == '\\' ? State.Text : State.Command; break;
        }
    }

    // MARK: Writing characters

    private void Put(Rune rune)
    {
        var row = screen[cursor.Row];
        if (ZeroWidth(rune.Value))
        {
            // A mark joins the character before it, the first half of a wide one.
            var column = pendingWrap ? cursor.Column : cursor.Column - 1;
            if (column < 0 || column >= row.Count) return;
            if (row[column].Text.Length == 0 && column > 0) column--;
            row[column] = row[column] with { Text = row[column].Text + rune };
            return;
        }
        var width = Wide(rune.Value) ? 2 : 1;
        if (pendingWrap || cursor.Column + width > Columns) { cursor.Column = 0; LineFeed(); row = screen[cursor.Row]; }
        Fill(row, cursor.Column + width);
        row[cursor.Column] = new(rune.ToString(), style, width == 2);
        if (width == 2 && cursor.Column + 1 < row.Count) row[cursor.Column + 1] = new("", style);
        if (cursor.Column + width >= Columns) { cursor.Column = Columns - 1; pendingWrap = true; }
        else cursor.Column += width;
    }
    private void Fill(List<TerminalCell> row, int count) { while (row.Count < Math.Min(count, Columns)) row.Add(TerminalCell.Blank); }
    private void Trim() { if (history.Count > HistoryLimit) history.RemoveRange(0, history.Count - HistoryLimit); }
    private void LineFeed()
    {
        pendingWrap = false;
        if (cursor.Row < Rows - 1) { cursor.Row++; return; }
        history.Add(screen[0]);
        screen.RemoveAt(0);
        screen.Add([]);
        Trim();
    }
    private void ReverseIndex()
    {
        pendingWrap = false;
        if (cursor.Row > 0) { cursor.Row--; return; }
        screen.RemoveAt(Rows - 1);
        screen.Insert(0, []);
    }
    private void Reset() { (style, screen, cursor, CursorShown, pendingWrap) = (default, Empty(Rows), (0, 0), true, false); }

    // MARK: Control sequences

    private void Control(string body, char final)
    {
        var numbers = body.Trim("?>= !\"#$%&'()*+,-./".ToCharArray()).Split(';').Select(part => int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out var number) ? number : 0).ToArray();
        int first = numbers[0], step = Math.Max(1, first);
        if (body.StartsWith('?'))
        {
            if (final is not ('h' or 'l')) return;
            foreach (var mode in numbers)
            {
                if (mode == 25) CursorShown = final == 'h';
                else if (mode == 2004) BracketedPaste = final == 'h';
                else if (mode == 2026) Holding = final == 'h';
            }
            return;
        }
        pendingWrap = false;
        switch (final)
        {
            case 'A': cursor.Row = Math.Max(0, cursor.Row - step); break;
            case 'B' or 'e': cursor.Row = Math.Min(Rows - 1, cursor.Row + step); break;
            case 'C' or 'a': cursor.Column = Math.Min(Columns - 1, cursor.Column + step); break;
            case 'D': cursor.Column = Math.Max(0, cursor.Column - step); break;
            case 'E': cursor = (Math.Min(Rows - 1, cursor.Row + step), 0); break;
            case 'F': cursor = (Math.Max(0, cursor.Row - step), 0); break;
            case 'G' or '`': cursor.Column = Math.Min(Columns - 1, step - 1); break;
            case 'd': cursor.Row = Math.Min(Rows - 1, step - 1); break;
            case 'H' or 'f': cursor = (Math.Min(Rows - 1, step - 1), Math.Min(Columns - 1, Math.Max(1, numbers.Length > 1 ? numbers[1] : 1) - 1)); break;
            case 'J': EraseScreen(first); break;
            case 'K': EraseLine(first); break;
            case 'X':
                var row = screen[cursor.Row];
                Fill(row, cursor.Column + step);
                for (var column = cursor.Column; column < Math.Min(row.Count, cursor.Column + step); column++) row[column] = TerminalCell.Blank;
                break;
            case 'm': Select(numbers); break;
            case 's': saved = cursor; break;
            case 'u': cursor = saved; break;
            case 'n' when first == 6: Reply?.Invoke($"\u001b[{cursor.Row + 1};{cursor.Column + 1}R"); break;
            // Windows asks what kind of terminal this is before it shows anything, and waits for the answer.
            case 'c' when !body.StartsWith('>') && !body.StartsWith('='): Reply?.Invoke("\u001b[?62;22c"); break;
        }
    }

    private void EraseScreen(int mode)
    {
        if (mode is 2 or 3) { screen = Empty(Rows); if (mode == 3) history.Clear(); return; }
        for (var row = mode == 1 ? 0 : cursor.Row + 1; row < (mode == 1 ? cursor.Row : Rows); row++) screen[row] = [];
        EraseLine(mode == 1 ? 1 : 0);
    }
    private void EraseLine(int mode)
    {
        var row = screen[cursor.Row];
        if (mode == 2) screen[cursor.Row] = [];
        else if (mode == 1) { Fill(row, cursor.Column + 1); for (var column = 0; column <= Math.Min(cursor.Column, row.Count - 1); column++) row[column] = TerminalCell.Blank; }
        else if (cursor.Column < row.Count) row.RemoveRange(cursor.Column, row.Count - cursor.Column);
    }

    private void Select(int[] codes)
    {
        static byte Byte(int value) => (byte)Math.Clamp(value, 0, 255);
        static TerminalColor Numbered(int value) => new(0, 0, 0, Byte(value));
        for (var index = 0; index < codes.Length; index++)
        {
            var code = codes[index];
            switch (code)
            {
                case 0: style = default; break;
                case 1: style = style with { Bold = true }; break;
                case 2: style = style with { Dim = true }; break;
                case 3: style = style with { Italic = true }; break;
                case 4: style = style with { Underline = true }; break;
                case 7: style = style with { Inverse = true }; break;
                case 9: style = style with { Strike = true }; break;
                case 22: style = style with { Bold = false, Dim = false }; break;
                case 23: style = style with { Italic = false }; break;
                case 24: style = style with { Underline = false }; break;
                case 27: style = style with { Inverse = false }; break;
                case 29: style = style with { Strike = false }; break;
                case >= 30 and <= 37: style = style with { Foreground = Numbered(code - 30) }; break;
                case 39: style = style with { Foreground = null }; break;
                case >= 40 and <= 47: style = style with { Background = Numbered(code - 40) }; break;
                case 49: style = style with { Background = null }; break;
                case >= 90 and <= 97: style = style with { Foreground = Numbered(code - 82) }; break;
                case >= 100 and <= 107: style = style with { Background = Numbered(code - 92) }; break;
                case 38 or 48:
                    TerminalColor? color = null;
                    if (index + 4 < codes.Length && codes[index + 1] == 2) { color = new(Byte(codes[index + 2]), Byte(codes[index + 3]), Byte(codes[index + 4])); index += 4; }
                    else if (index + 2 < codes.Length && codes[index + 1] == 5) { color = Numbered(codes[index + 2]); index += 2; }
                    style = code == 38 ? style with { Foreground = color } : style with { Background = color };
                    break;
            }
        }
    }

    // MARK: Size

    /// <summary>A row wider than the new width wraps onto the rows under it, the caret moving with its text, and rows that no longer fit go up into the history.</summary>
    public void Resize(int columns, int rows)
    {
        (columns, rows) = (Math.Max(1, columns), Math.Max(1, rows));
        if (columns == Columns && rows == Rows) return;
        var lines = new List<List<TerminalCell>>();
        (int Row, int Column) caret = (0, 0);
        for (var index = 0; index < screen.Count; index++)
        {
            if (index == cursor.Row) caret = (lines.Count + cursor.Column / columns, cursor.Column % columns);
            var row = screen[index];
            if (row.Count <= columns) lines.Add(row);
            else for (var start = 0; start < row.Count; start += columns) lines.Add(row.GetRange(start, Math.Min(columns, row.Count - start)));
        }
        while (lines.Count > caret.Row + 1 && lines.Count > rows && lines[^1].Count == 0) lines.RemoveAt(lines.Count - 1);
        if (lines.Count > rows)
        {
            var off = lines.Count - rows;
            history.AddRange(lines.Take(off));
            lines.RemoveRange(0, off);
            caret.Row -= off;
        }
        while (lines.Count < rows) lines.Add([]);
        (screen, Columns, Rows, pendingWrap) = (lines, columns, rows, false);
        cursor = (Math.Clamp(caret.Row, 0, rows - 1), Math.Clamp(caret.Column, 0, columns - 1));
        Trim();
    }

    // MARK: Reading the screen

    public static string Text(IEnumerable<TerminalCell> row) => string.Concat(row.Select(cell => cell.Text)).TrimEnd(' ');
    public string[] Lines() => screen.Select(row => Text(row)).ToArray();
    private int LastUsed => screen.FindLastIndex(row => row.Any(cell => cell.Text is not ("" or " ") || cell.Style.Background != null));

    /// <summary>A new shell starts on a clean screen: what the last one left goes up into the rows above.</summary>
    public void BeginAfresh()
    {
        history.AddRange(screen.Take(LastUsed + 1));
        Trim();
        Reset();
        (saved, BracketedPaste, Holding, state) = ((0, 0), false, false, State.Text);
    }
    /// <summary>Puts the caret below everything drawn, so a line of the pane's own never lands inside what the shell left.</summary>
    public void MoveBelowContent()
    {
        var below = LastUsed + 1;
        (style, state) = (default, State.Text);
        if (below < Rows) (pendingWrap, cursor) = (false, (below, 0));
        else { cursor = (Rows - 1, 0); LineFeed(); }
    }

    /// <summary>CJK, Hangul, full-width forms and most emoji take two columns.</summary>
    public static bool Wide(int code) => code is >= 0x1100 and <= 0x115F or >= 0x2E80 and <= 0xA4CF and not 0x303F or >= 0xAC00 and <= 0xD7A3 or >= 0xF900 and <= 0xFAFF or >= 0xFE30 and <= 0xFE4F
        or >= 0xFF00 and <= 0xFF60 or >= 0xFFE0 and <= 0xFFE6 or >= 0x1F300 and <= 0x1F64F or >= 0x1F900 and <= 0x1F9FF or >= 0x20000 and <= 0x3FFFD;
    public static bool ZeroWidth(int code) => code is >= 0x300 and <= 0x36F or 0x200D or >= 0xFE00 and <= 0xFE0F;

    /// <summary>A path as it is typed for the shell when a file is dropped on it.</summary>
    public static string Quoted(string path) => "\"" + path + "\"";
}
