using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>The pane beside The Loop's page with the lasso shell in it. Mirrors LoopTerminalPane.</summary>
internal sealed class LoopTerminal : DockPanel, IDisposable
{
    private readonly TerminalSession session = new();
    private readonly TerminalView view;

    internal LoopTerminal(Action close)
    {
        Background = TerminalView.Ground;
        view = new(session);
        var head = new Border { Child = LoopParts.Row([Theme.Icon("\uE756", 13, LoopLook.Ink2)], LoopLook.Text("Lasso Terminal", 13, weight: FontWeights.Medium), [LoopParts.Tool("\uE711", close, "Close the terminal (Ctrl+`)", 11)]), Padding = new(14, 7, 8, 7), BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1) };
        SetDock(head, Dock.Top);
        Children.Add(head);
        Children.Add(new Border { Child = view, Padding = new(10, 8, 6, 8) });
    }

    /// <summary>The pane is showing: the first time, the shell starts.</summary>
    internal void Begin() => view.Begin();
    public void Dispose() => session.Dispose();
}

/// <summary>The shell's screen drawn cell by cell, and the keys sent to it. Mirrors LoopTerminalNSView.</summary>
internal sealed class TerminalView : FrameworkElement
{
    private const double Size = 12.5, Inset = 2;
    internal static readonly Brush Ground = Theme.Solid(0xFF0B0B0A);
    private static readonly Color Ink = Color.FromRgb(0xF1, 0xEA, 0xCB), Caret = Color.FromRgb(0x8E, 0xC5, 0xF4), Dark = Color.FromRgb(0x0B, 0x0B, 0x0A);
    private readonly TerminalSession session;
    private readonly DispatcherTimer settling = new() { Interval = TimeSpan.FromSeconds(0.15) }, held = new() { Interval = TimeSpan.FromSeconds(0.08) };
    private readonly Dictionary<Color, SolidColorBrush> brushes = [];
    private readonly Size cell;
    /// <summary>How many rows above the screen the view is showing; 0 follows the shell.</summary>
    private int lookBack;
    private double wheel;
    /// <summary>A selection from one cell to another, counted in all rows.</summary>
    private ((int Row, int Column) Start, (int Row, int Column) End)? selection;

    internal TerminalView(TerminalSession session)
    {
        this.session = session;
        (Focusable, FocusVisualStyle, AllowDrop, Cursor, ClipToBounds) = (true, null, true, Cursors.IBeam, true);
        System.Windows.Automation.AutomationProperties.SetName(this, "Lasso terminal");
        InputMethod.SetIsInputMethodEnabled(this, true);
        var letter = Glyph("M", FontWeights.Normal, FontStyles.Normal, Brushes.White, 1);
        cell = new(letter.WidthIncludingTrailingWhitespace, Math.Ceiling(letter.Height + 2));
        settling.Tick += (_, _) => { settling.Stop(); if (IsVisible && ActualWidth > 40 && ActualHeight > 40) session.Resize(Fits.Columns, Fits.Rows); };
        held.Tick += (_, _) => { held.Stop(); InvalidateVisual(); };
        // The shell sees a size only once it has settled: narrowing the screen wraps every row on it again.
        SizeChanged += (_, _) => { settling.Stop(); settling.Start(); };
        session.Changed += () =>
        {
            lookBack = 0;
            held.Stop();
            if (session.Screen.Holding) held.Start(); else InvalidateVisual();
        };
        GotKeyboardFocus += (_, _) => InvalidateVisual();
        LostKeyboardFocus += (_, _) => InvalidateVisual();
        ContextMenuOpening += (_, _) => ContextMenu = Menu();
        ContextMenu = LoopMenu.Make([]);
    }

    private (int Columns, int Rows) Fits => (Math.Max(20, (int)((ActualWidth - Inset * 2) / cell.Width)), Math.Max(4, (int)((ActualHeight - Inset * 2) / cell.Height)));

    internal void Begin() => Dispatcher.BeginInvoke(() =>
    {
        if (!IsVisible || ActualWidth <= 40) return;
        session.StartIfNew(Fits.Columns, Fits.Rows);
        Focus();
    }, DispatcherPriority.ContextIdle);

    // MARK: Drawing

    private static FormattedText Glyph(string text, FontWeight weight, FontStyle slant, Brush ink, double dpi) => new(text, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, new(Theme.Mono, slant, weight, FontStretches.Normal), Size, ink, null, TextFormattingMode.Display, dpi);
    private SolidColorBrush Of(Color color) { if (brushes.TryGetValue(color, out var known)) return known; if (brushes.Count > 2000) brushes.Clear(); var made = new SolidColorBrush(color); made.Freeze(); return brushes[color] = made; }
    private static Color? Of(TerminalColor? color) { if (color is not { } value) return null; var (red, green, blue) = value.Shown(); return Color.FromRgb(red, green, blue); }
    private int Top => Math.Max(0, session.Screen.Total - session.Screen.Rows - lookBack);

    protected override void OnRender(DrawingContext drawing)
    {
        drawing.DrawRectangle(Ground, null, new(0, 0, ActualWidth, ActualHeight));
        var screen = session.Screen;
        var dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        // Cells side by side meet on whole pixels, with no seam between them.
        double Snap(double value) => Math.Round(value * dpi) / dpi;
        Rect Box(double x, double y, double width, double height) { double left = Snap(x), top = Snap(y); return new(left, top, Math.Max(0, Snap(x + width) - left), Math.Max(0, Snap(y + height) - top)); }
        for (var index = 0; index < screen.Rows && Top + index < screen.Total; index++)
        {
            var row = screen.Row(Top + index);
            var y = Inset + index * cell.Height;
            for (var column = 0; column < row.Count; column++)
            {
                var item = row[column];
                var x = Inset + column * cell.Width;
                var ink = Of(item.Style.Foreground) ?? Ink;
                var ground = Of(item.Style.Background);
                if (item.Style.Inverse) (ink, ground) = (ground ?? Dark, ink);
                if (IsSelected(Top + index, column)) ground = Color.FromArgb(0x59, Caret.R, Caret.G, Caret.B);
                if (ground is { } fill) drawing.DrawRectangle(Of(fill), null, Box(x, y, cell.Width * (item.Wide ? 2 : 1), cell.Height));
                if (item.Text is "" or " ") continue;
                if (item.Style.Dim) ink.A = 0x8C;
                Rect? block = item.Text switch
                {
                    "\u2588" => Box(x, y, cell.Width, cell.Height), "\u2580" => Box(x, y, cell.Width, cell.Height / 2), "\u2584" => Box(x, y + cell.Height / 2, cell.Width, cell.Height / 2),
                    "\u258C" => Box(x, y, cell.Width / 2, cell.Height), "\u2590" => Box(x + cell.Width / 2, y, cell.Width / 2, cell.Height), _ => null,
                };
                if (block is { } shape) { drawing.DrawRectangle(Of(ink), null, shape); continue; }
                // Letters that share a look are drawn together, which keeps a full screen quick.
                var run = item.Text;
                var next = column + 1;
                if (!item.Wide && item.Text[0] < 0x7F)
                    while (next < row.Count && row[next] is { Wide: false, Text: { Length: 1 } more } && more[0] is >= ' ' and < '\u007F' && row[next].Style == item.Style && IsSelected(Top + index, next) == IsSelected(Top + index, column) && ground == null) { run += more; next++; }
                var text = Glyph(run, item.Style.Bold ? FontWeights.SemiBold : FontWeights.Normal, item.Style.Italic ? FontStyles.Italic : FontStyles.Normal, Of(ink), dpi);
                if (item.Style.Underline) text.SetTextDecorations(TextDecorations.Underline);
                if (item.Style.Strike) text.SetTextDecorations(TextDecorations.Strikethrough);
                drawing.DrawText(text, new(x, y + 1));
                column = next - 1;
            }
        }
        var caret = screen.HistoryCount + screen.Cursor.Row - Top;
        if (screen.CursorShown && lookBack == 0 && caret >= 0 && caret < screen.Rows)
            drawing.DrawRectangle(Of(IsKeyboardFocused ? Caret : Color.FromArgb(0x73, Caret.R, Caret.G, Caret.B)), null, Box(Inset + screen.Cursor.Column * cell.Width, Inset + caret * cell.Height + 1, 2, cell.Height - 2));
    }

    // MARK: Keys

    protected override void OnKeyDown(KeyEventArgs e)
    {
        var key = e.Key == Key.System ? e.SystemKey : e.Key;
        var modifiers = Keyboard.Modifiers;
        bool control = modifiers.HasFlag(ModifierKeys.Control), shift = modifiers.HasFlag(ModifierKeys.Shift), alt = modifiers.HasFlag(ModifierKeys.Alt);
        if (control && !alt)
        {
            if (key == Key.V || shift && key == Key.Insert) { Paste(); e.Handled = true; return; }
            // Ctrl+C copies what is selected, and otherwise goes to the shell, as Windows Terminal has it.
            if (key == Key.C && (shift || selection != null)) { Copy(); e.Handled = true; return; }
            if (key == Key.A && shift) { SelectAll(); e.Handled = true; return; }
        }
        if (!session.Running)
        {
            if (key == Key.Enter && session.Begun) { session.Restart(Fits.Columns, Fits.Rows); e.Handled = true; }
            return;
        }
        if (Sequence(key, control, shift, alt) is not { } sent) return;
        e.Handled = true;
        Write(sent);
    }

    protected override void OnTextInput(TextCompositionEventArgs e)
    {
        // Letters come here as the keyboard's own layout makes them; the rest are handled as keys.
        if (!session.Running || e.Text.Length == 0 || e.Text[0] < ' ' || e.Text[0] == '\u007F') return;
        e.Handled = true;
        Write(e.Text);
    }

    private void Write(string text) { (lookBack, selection) = (0, null); session.Send(text); InvalidateVisual(); }

    /// <summary>What a terminal sends for a key: arrows and the like as escape codes, Control with a letter as its control character.</summary>
    private static string? Sequence(Key key, bool control, bool shift, bool alt)
    {
        string Arrow(char end) => alt ? $"\u001b[1;3{end}" : control ? $"\u001b[1;5{end}" : $"\u001b[{end}";
        switch (key)
        {
            case Key.Up: return Arrow('A');
            case Key.Down: return Arrow('B');
            case Key.Right: return Arrow('C');
            case Key.Left: return Arrow('D');
            case Key.Home: return "\u001b[H";
            case Key.End: return "\u001b[F";
            case Key.PageUp: return "\u001b[5~";
            case Key.PageDown: return "\u001b[6~";
            case Key.Delete: return "\u001b[3~";
            case Key.Enter: return "\r";
            case Key.Tab: return shift ? "\u001b[Z" : "\t";
            case Key.Back: return alt ? "\u001b\u007f" : "\u007f";
            case Key.Escape: return "\u001b";
        }
        if (!control || alt) return null;
        if (key is >= Key.A and <= Key.Z) return ((char)(key - Key.A + 1)).ToString();
        return key == Key.Space ? "\0" : null;
    }

    private void Paste()
    {
        try { if (session.Running && Clipboard.ContainsText() && Clipboard.GetText() is { Length: > 0 } text) { lookBack = 0; session.Paste(text); } }
        catch (System.Runtime.InteropServices.COMException) { }
    }
    private void Copy() { if (SelectedText() is { Length: > 0 } text) LoopParts.Copy(text); selection = null; InvalidateVisual(); }
    private void SelectAll() { selection = ((0, 0), (Math.Max(0, session.Screen.Total - 1), session.Screen.Columns)); InvalidateVisual(); }
    private ContextMenu Menu() => LoopMenu.Make([new("Copy", selection == null ? null : Copy, Keys: "Ctrl+C"), new("Paste", session.Running ? Paste : null, Keys: "Ctrl+V"), new("Select All", SelectAll, Keys: "Ctrl+Shift+A")]);

    // MARK: Pointer

    private (int Row, int Column) CellAt(Point point) => (Top + Math.Clamp((int)((point.Y - Inset) / cell.Height), 0, session.Screen.Rows - 1), Math.Clamp((int)Math.Round((point.X - Inset) / cell.Width), 0, session.Screen.Columns));
    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e) { Focus(); var place = CellAt(e.GetPosition(this)); selection = (place, place); CaptureMouse(); InvalidateVisual(); e.Handled = true; }
    protected override void OnMouseMove(MouseEventArgs e) { if (!IsMouseCaptured || selection is not { } from) return; selection = (from.Start, CellAt(e.GetPosition(this))); InvalidateVisual(); }
    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e) { ReleaseMouseCapture(); if (selection is { } range && range.Start == range.End) { selection = null; InvalidateVisual(); } }
    protected override void OnMouseWheel(MouseWheelEventArgs e)
    {
        wheel += e.Delta / 40.0;
        var step = (int)wheel;
        if (step == 0) return;
        wheel -= step;
        lookBack = Math.Clamp(lookBack + step, 0, session.Screen.HistoryCount);
        InvalidateVisual();
        e.Handled = true;
    }

    private ((int Row, int Column) Start, (int Row, int Column) End)? Ordered => selection is not { } range ? null : range.Start.CompareTo(range.End) <= 0 ? range : (range.End, range.Start);
    private bool IsSelected(int row, int column) => Ordered is { } range && (row, column).CompareTo(range.Start) >= 0 && (row, column).CompareTo(range.End) < 0;
    private string? SelectedText()
    {
        if (Ordered is not { } range) return null;
        var lines = new List<string>();
        for (var row = range.Start.Row; row <= Math.Min(range.End.Row, session.Screen.Total - 1); row++)
        {
            var cells = session.Screen.Row(row);
            int from = row == range.Start.Row ? range.Start.Column : 0, to = row == range.End.Row ? Math.Min(range.End.Column, cells.Count) : cells.Count;
            lines.Add(from < to ? TerminalScreen.Text(cells.Skip(from).Take(to - from)) : "");
        }
        return string.Join(Environment.NewLine, lines);
    }

    // MARK: Files dropped on it

    protected override void OnDragOver(DragEventArgs e) { e.Effects = session.Running && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None; e.Handled = true; }
    protected override void OnDrop(DragEventArgs e)
    {
        if (!session.Running || e.Data.GetData(DataFormats.FileDrop) is not string[] { Length: > 0 } files) return;
        session.Paste(string.Join(' ', files.Select(TerminalScreen.Quoted)));
        Focus();
        e.Handled = true;
    }
}
