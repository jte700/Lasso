using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Media.Media3D;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Microsoft.Win32;

namespace Lasso.Windows.Ui;

/// <summary>
/// A file as The Loop shows it: its pages, cells, slides, code, drawing or part, at the cited place,
/// with what the latest version changed tinted. Mirrors LoopFileViewer.
/// </summary>
internal sealed class LoopFileView : DockPanel, IDisposable
{
    private const int MostLines = 60_000, ShownText = 5_000_000;
    private static readonly TimeSpan SlowAfter = TimeSpan.FromSeconds(4);
    private readonly LoopStore store;
    private readonly LoopSource source;
    private readonly string file;
    private readonly LoopCitation? cited;
    private readonly CancellationTokenSource closing = new();
    private readonly Grid stage = new();
    private readonly Border note = new() { Background = Theme.Solid(0xF01F1F1C), BorderBrush = Theme.Solid(0x24F6F4EC), BorderThickness = new(1), CornerRadius = new(10), Padding = new(12, 7, 12, 8), Margin = new(16, 0, 16, 14), VerticalAlignment = VerticalAlignment.Bottom, HorizontalAlignment = HorizontalAlignment.Center, MaxWidth = 520, Visibility = Visibility.Collapsed };
    private readonly List<IDisposable> held = [];
    private bool original, tables;
    private Func<string, bool>? find;

    /// <summary>The cited cell once its sheet is read, so the file can be opened there.</summary>
    internal event Action<LoopCellPlace?>? Found;
    private LoopAnchor? Anchor => cited?.Anchor;

    internal LoopFileView(LoopStore store, LoopSource source, string file, LoopCitation? cited)
    {
        (this.store, this.source, this.file, this.cited) = (store, source, file, cited);
        Background = LoopLook.Page;
        var layers = new Grid { Children = { stage, note } };
        Children.Add(layers);
        Load();
    }

    public void Dispose() { closing.Cancel(); Release(); }
    private void Release() { foreach (var each in held) each.Dispose(); held.Clear(); foreach (var player in stage.Children.OfType<MediaElement>()) player.Stop(); }

    /// <summary>Looks for words in the file, when what is shown can be searched.</summary>
    internal bool Find(string words) => find?.Invoke(words) == true;
    internal bool CanFind => find != null;

    private void Put(UIElement view)
    {
        using var dark = LoopLook.As(true);
        stage.Children.Clear();
        stage.Children.Add(view);
    }

    private void Say(string? words, UIElement? action = null)
    {
        using var dark = LoopLook.As(true);
        note.Visibility = words == null ? Visibility.Collapsed : Visibility.Visible;
        if (words != null) note.Child = LoopParts.Across(12, LoopLook.Text(words, 12, LoopLook.Ink2, wrap: true), action);
    }

    private void Bar(params UIElement[] parts)
    {
        foreach (var old in Children.OfType<Border>().ToArray()) Children.Remove(old);
        if (parts.Length == 0) return;
        var bar = new Border { Child = LoopParts.Across(10, parts), Padding = new(16, 7, 16, 7), BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1) };
        SetDock(bar, Dock.Top);
        Children.Insert(0, bar);
    }

    // MARK: Choosing a viewer

    private async void Load()
    {
        using (LoopLook.As(true))
        {
            Release();
            Say(null);
            find = null;
            Put(LoopParts.Loading("Reading the file…"));
        }
        var token = closing.Token;
        try
        {
            if (LoopFiles.Export(source, store.FilesIn(source.DirectoryId)) is { } export)
            {
                var beside = await store.Resolve(export, token);
                var shown = new LoopFileView(store, export, beside, null);
                held.Add(shown);
                Put(shown);
                Say(LoopFiles.CadNote(source, export));
                return;
            }
            switch (LoopFiles.Viewer(source))
            {
                case LoopViewer.Pages: await Pages(token); break;
                case LoopViewer.Sheet: await Sheet(null, token); break;
                case LoopViewer.Slides: await Slides(token); break;
                case LoopViewer.Document: await Document(token); break;
                case LoopViewer.Code: await Words(true, token); break;
                case LoopViewer.Text: await Words(false, token); break;
                case LoopViewer.Mesh: await Mesh(token); break;
                case LoopViewer.Wireframe or LoopViewer.Plan or LoopViewer.LandXml: await Model(token); break;
                case LoopViewer.Picture: await Picture(token); break;
                case LoopViewer.Media: Media(); break;
                default: await Other(token); break;
            }
        }
        catch (OperationCanceledException) when (closing.IsCancellationRequested) { }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is NotSupportedException or FormatException or UnauthorizedAccessException or FileFormatException or COMException or InvalidOperationException)
        {
            if (closing.IsCancellationRequested) return;
            HostPaths.Log($"The Loop could not show {source.Extension}: {error.Message}");
            using var dark = LoopLook.As(true);
            if (!System(false)) Nothing(error is ApiException ? error.Message : "Lasso couldn’t draw this file. Edit opens it in its own app.");
        }
    }

    private void Nothing(string message) => Put(LoopParts.Empty("\uE8A5", "No Preview for This File", message));

    // MARK: Pages, slides and Word documents

    private async Task Pages(CancellationToken token)
    {
        var target = await store.ShareTarget(source, token);
        await Paged(target, false, token);
        try
        {
            var changed = (await store.Api.GetAsync($"api/loop/passages?{LoopStore.Query(source)}", token)).Items("changes").Select(LoopPassage.Read).Where(change => change.Page != null && !string.IsNullOrEmpty(change.After)).ToArray();
            if (changed.Length > 0 && stage.Children.OfType<ScrollViewer>().FirstOrDefault()?.Content is PageView view) Tint(view, changed);
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    private async Task Paged(LoopShareTarget target, bool laidOut, CancellationToken token)
    {
        PageView view;
        using (LoopLook.As(true)) view = new((page, stop) => PagePicture.Load(store.Api, target.ObjectId, target.VersionId, null, page, laidOut, stop));
        held.Add(view);
        string? problem = null;
        view.Failed += message => problem = message;
        var asked = Anchor?.Page ?? 1;
        var first = await view.Open(Math.Max(1, asked));
        token.ThrowIfCancellationRequested();
        if (first == null) throw new ApiException(422, problem ?? "This page couldn’t be drawn.");
        string? sought = cited?.Linked;
        view.Overlay += (drawing, number, rect) =>
        {
            if (string.IsNullOrWhiteSpace(sought) || view.Page(number) is not { } page || PageWords.Find(page.Words, sought) is not { } place) return;
            foreach (var bar in PageWords.Bars(page.Words[place.First..(place.Last + 1)])) drawing.DrawRectangle(Theme.Solid(0x70FFD60A), null, new(rect.X + bar.X * rect.Width, rect.Y + bar.Y * rect.Height, bar.Width * rect.Width, bar.Height * rect.Height));
        };
        Put(view.Scroll);
        if (asked > 1) view.Reveal(asked, 0);
        find = words => { sought = words; view.InvalidateVisual(); _ = Seek(view, words, first.Sizes.Length, token); return true; };
    }

    /// <summary>Goes to the next page that has the words.</summary>
    private static async Task Seek(PageView view, string words, int pages, CancellationToken token)
    {
        for (var number = 1; number <= pages && !token.IsCancellationRequested; number++)
            if (await view.Fetch(number) is { } page && PageWords.Find(page.Words, words) is { } place) { view.Reveal(number, page.Words[place.First].Y, 0.3); return; }
    }

    private void Tint(PageView view, LoopPassage[] changes)
    {
        IEnumerable<(PageWord Bar, LoopPassage Change)> On(int number) => view.Page(number) is not { } page ? [] : changes.Where(change => change.Page == number)
            .SelectMany(change => PageWords.Find(page.Words, change.After!) is { } place ? PageWords.Bars(page.Words[place.First..(place.Last + 1)]).Select(bar => (bar, change)) : []);
        view.Overlay += (drawing, number, rect) => { foreach (var (bar, _) in On(number)) drawing.DrawRectangle(Theme.Solid(0x38FF9500), null, new(rect.X + bar.X * rect.Width, rect.Y + bar.Y * rect.Height, bar.Width * rect.Width, bar.Height * rect.Height)); };
        view.MouseMove += (_, e) =>
        {
            var at = e.GetPosition(view);
            var said = changes.Select(change => change.Page!.Value).Distinct().Select(number => view.RectOf(number) is { } rect && rect.Contains(at)
                ? On(number).FirstOrDefault(mark => new Rect(mark.Bar.X, mark.Bar.Y, mark.Bar.Width, mark.Bar.Height).Contains((at.X - rect.X) / rect.Width, (at.Y - rect.Y) / rect.Height)).Change : null).FirstOrDefault(change => change != null);
            Say(said?.Words);
        };
        view.MouseLeave += (_, _) => Say(null);
        view.InvalidateVisual();
    }

    private async Task Slides(CancellationToken token)
    {
        var target = await store.ShareTarget(source, token);
        try { await Paged(target, true, token); if (Anchor?.Slide is { } slide && stage.Children.OfType<ScrollViewer>().FirstOrDefault()?.Content is PageView view) view.Reveal(slide, 0); }
        catch (ApiException error) { await Kept(target, error.Message, token); }
    }

    /// <summary>A Word document's pages where Word can lay them out, and otherwise its words.</summary>
    private async Task Document(CancellationToken token)
    {
        var target = await store.ShareTarget(source, token);
        try { await Paged(target, true, token); }
        catch (ApiException error) { if (!System(false)) await Kept(target, error.Message, token); else Say(null); }
    }

    /// <summary>What the suggestion card would show of the file.</summary>
    private async Task Kept(LoopShareTarget target, string? why, CancellationToken token)
    {
        var preview = DocumentPreview.Parse(await store.Api.GetAsync($"api/dependency-objects/{LassoApi.Escape(target.ObjectId)}/preview" + (target.VersionId == null ? "" : $"?version={LassoApi.Escape(target.VersionId)}"), token));
        token.ThrowIfCancellationRequested();
        if (preview == null) { Nothing(why ?? "Lasso couldn’t draw this file. Edit opens it in its own app."); return; }
        using var dark = LoopLook.As(true);
        var pane = new PreviewPane(store.Api) { Margin = new(16) };
        pane.Show(new Suggestion { InsertText = "", Label = source.Name, Path = source.Path, ProjectId = target.ProjectId, ObjectId = target.ObjectId, VersionId = target.VersionId, SnapshotId = store.Overview.Directory(source.DirectoryId)?.SnapshotId },
            preview, HostSettings.Current.ColorOf(source.DirectoryId).Wpf(), Math.Max(300, ActualHeight - 32), false);
        Put(pane);
        if (why != null) Say(why);
    }

    // MARK: Cells

    private async Task Sheet(string? version, CancellationToken token)
    {
        var answer = await store.Book(source, version, token);
        var book = await Task.Run(() => LoopBook.Read(answer, source.Name), token);
        if (book == null) throw new ApiException(422, "Lasso found no cells in this file.");
        token.ThrowIfCancellationRequested();
        ShowBook(book, version == null ? book.Place(Anchor) : null);
    }

    private void ShowBook(LoopBook book, LoopCellPlace? place)
    {
        using var dark = LoopLook.As(true);
        Found?.Invoke(place);
        var parts = new List<UIElement> { LoopParts.Choices([("Cells", !original, () => { if (original) { original = false; Load(); } }), ("Original Layout", original, () => { if (!original) { original = true; Release(); using (LoopLook.As(true)) { ShowBook(book, place); if (!System(true)) Nothing("Windows has no preview for this kind of file. Installing Excel adds one."); } } })]) };
        if (book.Versions.Length > 1)
        {
            var shown = Array.FindIndex(book.Versions, version => version.Id == book.Version);
            parts.Add(LoopParts.MenuButton(shown <= 0 ? "Latest version" : LoopFormat.Full(book.Versions[shown].At), () => book.Versions.Select((version, index) => new LoopMenu.Item((index == 0 ? "Latest · " : "") + LoopFormat.Full(version.At) + (version.Kept ? "" : " · copy not kept"),
                version.Kept ? () => Swap(version.Id) : null, index == Math.Max(0, shown))), "Show an earlier version of this file", glyph: "\uE81C"));
        }
        Bar([.. parts]);
        if (original) return;
        var chosen = place?.Sheet ?? 0;
        var grid = new CellGrid { Accent = LoopSheetAccent };
        var body = new DockPanel();
        var foot = new Border { BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 0), Padding = new(8, 4, 12, 4) };
        SetDock(foot, Dock.Bottom);
        if (book.Sheets.Length > 1 || book.Sheets[0].Cells.Truncated) body.Children.Add(foot);
        body.Children.Add(grid.Scroll);
        var changed = book.ChangedOn(chosen);
        void Turn(int index)
        {
            using var held = LoopLook.As(true);
            chosen = index;
            changed = book.ChangedOn(index);
            var cells = book.Sheets[index].Cells;
            grid.Cover = (row, column) => changed.ContainsKey((row, column)) ? (Theme.Solid(0x33FF9500), false) : null;
            grid.Show(cells);
            if (place != null && place.Sheet == index && cells.Columns.Length > 0) { var range = new SheetRange(place.Number, place.Number, place.Column ?? 0, place.Column ?? cells.Columns.Length - 1); grid.Highlight([range]); grid.Dispatcher.BeginInvoke(() => grid.Reveal(range, true), global::System.Windows.Threading.DispatcherPriority.Loaded); }
            var tabs = new StackPanel { Orientation = Orientation.Horizontal };
            if (book.Sheets.Length > 1)
                for (var i = 0; i < book.Sheets.Length; i++) { var to = i; var tab = LoopLook.Clickable(LoopLook.Text(book.Sheets[i].Name, 12, i == index ? LoopLook.Ink : LoopLook.Ink2, FontWeights.Medium), () => Turn(to), book.Sheets[i].Name, i == index); tab.Padding = new(10, 3, 10, 4); tabs.Children.Add(tab); }
            var scroll = new ScrollViewer { Content = tabs, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false };
            foot.Child = LoopParts.Row([], scroll, cells.Truncated ? [LoopLook.Text($"Showing the first {LoopFormat.Count(cells.Rows.Length)} rows and {cells.Columns.Length} columns", 11.5, LoopLook.Ink3)] : null);
        }
        grid.MouseMove += (_, e) => Say(grid.CellAt(e.GetPosition(grid)) is { } at && changed.TryGetValue(at, out var change) ? change.Words : null);
        grid.MouseLeave += (_, _) => Say(null);
        Turn(chosen);
        Put(body);
        find = words =>
        {
            for (var step = 0; step < book.Sheets.Length; step++)
            {
                var index = (chosen + step) % book.Sheets.Length;
                var cells = book.Sheets[index].Cells;
                foreach (var (number, row) in cells.Rows)
                {
                    var column = Array.FindIndex(row, cell => cell.Contains(words, StringComparison.CurrentCultureIgnoreCase));
                    if (column < 0) continue;
                    if (index != chosen) Turn(index);
                    grid.Highlight([new(number, number, column, column)]);
                    grid.Reveal(new(number, number, column, column), true);
                    return true;
                }
            }
            return true;
        };
    }

    private static readonly Color LoopSheetAccent = ((SolidColorBrush)LoopLook.Sky).Color;

    private async void Swap(string version)
    {
        try { await Sheet(version, closing.Token); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { if (!closing.IsCancellationRequested) store.Say("That version couldn’t be opened.", error); }
    }

    // MARK: Code and text

    private async Task Words(bool code, CancellationToken token)
    {
        var text = await Task.Run(() => File.ReadAllText(file), token);
        if (text.Length > ShownText) text = text[..ShownText];
        text = text.ReplaceLineEndings("\n");
        var lines = text.Split('\n');
        LoopPassage[] changes = [];
        if (!code)
            try { changes = (await store.Api.GetAsync($"api/loop/passages?{LoopStore.Query(source)}", token)).Items("changes").Select(LoopPassage.Read).ToArray(); }
            catch (Exception error) when (LassoApi.IsExpected(error)) { }
        token.ThrowIfCancellationRequested();
        using var dark = LoopLook.As(true);
        var view = new ParagraphView { Accent = LoopSheetAccent, Inset = new(code ? 62 : 22, 14, 18, 40) };
        view.Show(lines.Take(MostLines).Select(line => new Paragraph(line.Length > 4000 ? line[..4000] : line.Replace("\t", "    "), code ? 12.5 : 14, code ? Theme.Mono : null, After: code ? 1 : 4)).ToArray());
        var cover = (Brush)Theme.Solid(0x30FF9500);
        var marked = changes.Select(change => (Range: change.In(text), Change: change)).Where(mark => mark.Range != null).Select(mark => (From: text.AsSpan(0, mark.Range!.Value.Start).Count('\n'), To: text.AsSpan(0, mark.Range!.Value.End).Count('\n'), mark.Change)).ToArray();
        var focus = Anchor?.Line is { } line ? line - 1 : (int?)null;
        view.Cover = index => index == focus ? (Theme.Solid(0x408EC5F4), false) : marked.Any(mark => index >= mark.From && index <= mark.To) ? (cover, false) : null;
        if (code) view.Margins = index => (index + 1).ToString(global::System.Globalization.CultureInfo.InvariantCulture);
        view.SelectionChanged += () =>
        {
            var selected = view.Selection;
            if (selected.End <= selected.Start) { Say(null); return; }
            int from = view.Text.AsSpan(0, selected.Start).Count('\n') + 1, to = view.Text.AsSpan(0, selected.End).Count('\n') + 1;
            if (code) { var named = from == to ? $"line {from}" : $"lines {from}–{to}"; Say($"{LoopFormat.Capitalized(named)}: write “{source.Name} {named}” to insert {(from == to ? "it" : "them")}"); }
            else Say(marked.FirstOrDefault(mark => mark.From < to && mark.To >= from - 1).Change?.Words);
        };
        view.Focusable = true;
        view.FocusVisualStyle = null;
        view.KeyDown += (_, e) => { if (e.Key == Key.C && Keyboard.Modifiers == ModifierKeys.Control && view.Selection is { } chosen && chosen.End > chosen.Start) { e.Handled = true; LoopParts.Copy(view.Text[chosen.Start..chosen.End]); } };
        view.PreviewMouseLeftButtonDown += (_, _) => view.Focus();
        Put(view.Scroll);
        if (focus is { } at && at >= 0) _ = view.Dispatcher.BeginInvoke(() => { var start = view.Text.Split('\n').Take(at).Sum(each => each.Length + 1); view.Select(new(start, start)); }, global::System.Windows.Threading.DispatcherPriority.Loaded);
        find = words =>
        {
            var from = Math.Min(view.Text.Length, view.Selection.End);
            var found = view.Text.IndexOf(words, from, StringComparison.CurrentCultureIgnoreCase);
            if (found < 0) found = view.Text.IndexOf(words, StringComparison.CurrentCultureIgnoreCase);
            if (found >= 0) view.Select(new(found, found + words.Length));
            return true;
        };
        if (lines.Length > MostLines) Say($"Showing the first {LoopFormat.Count(MostLines)} lines.");
    }

    // MARK: Drawings, parts and solids

    private async Task Model(CancellationToken token)
    {
        using (LoopLook.As(true)) Put(LoopParts.Loading(source.Extension == "landxml" ? "Reading the survey…" : source.Extension is "step" or "stp" ? "Reading the model…" : "Reading the drawing…"));
        using var slow = CancellationTokenSource.CreateLinkedTokenSource(token);
        _ = Task.Delay(SlowAfter, slow.Token).ContinueWith(_ => Dispatcher.BeginInvoke(() => { if (!slow.IsCancellationRequested) Say("A detailed model takes a while the first time. After that it opens at once."); }), slow.Token, TaskContinuationOptions.OnlyOnRanToCompletion, TaskScheduler.Default);
        if (source.Extension == "landxml")
        {
            var preview = await store.Preview(source, null, token);
            slow.Cancel();
            var plan = preview.Str("kind") == "model-plan" ? ModelPreview.Parse(preview) : null;
            var listed = preview.Items("tables").Where(table => table.Strings("headers").Length > 0).ToArray();
            if (plan == null && listed.Length == 0) throw new ApiException(422, "Lasso found nothing it can draw in this file.");
            void Show()
            {
                using var dark = LoopLook.As(true);
                if (plan != null && listed.Length > 0) Bar(LoopParts.Choices([("Plan", !tables, () => { tables = false; Show(); }), ("Tables", tables, () => { tables = true; Show(); })]));
                if (plan != null && !tables) Draw(plan); else { Put(Tables(listed)); Say(null); }
            }
            Show();
            return;
        }
        var model = await store.Model(source, Anchor?.Element, token);
        slow.Cancel();
        if (model == null) throw new ApiException(422, "Lasso found nothing it can draw in this file.");
        Draw(model);
    }

    private void Draw(ModelPreview model)
    {
        using var dark = LoopLook.As(true);
        var view = new ModelView(model, LoopSheetAccent, pans: true) { Margin = new(14) };
        Put(view);
        Hint(view.Reset, LoopFiles.Hint(model.Orbit != null ? LoopViewer.Wireframe : LoopViewer.Plan)!);
    }

    private void Hint(Action reset, string words)
    {
        using var dark = LoopLook.As(true);
        var button = LoopLook.Clickable(LoopLook.Text("Reset View", 12, weight: FontWeights.SemiBold), reset, "Reset View");
        button.Padding = new(8, 2, 8, 3);
        Say(words, button);
    }

    private static UIElement Tables(global::System.Text.Json.JsonElement[] tables)
    {
        var rows = new List<object>();
        foreach (var table in tables)
        {
            var headers = table.Strings("headers");
            var title = LoopLook.Text(table.Str("title") ?? "", 15, weight: FontWeights.SemiBold);
            title.Margin = new(22, 20, 22, 8);
            rows.Add(title);
            rows.Add(headers);
            rows.AddRange(table.Get("rows").ValueKind == global::System.Text.Json.JsonValueKind.Array ? table.Get("rows").EnumerateArray().Select(row => (object)new Line(Enumerable.Range(0, headers.Length).Select(index => index < row.GetArrayLength() ? row[index].ToString() : "").ToArray())) : []);
            if (table.Int("moreRows") is > 0 and var more) { var words = LoopLook.Text($"And {LoopFormat.Count(more)} more", 12, LoopLook.Ink3); words.Margin = new(22, 6, 22, 0); rows.Add(words); }
        }
        UIElement Row(string[] cells, bool head)
        {
            var row = new global::System.Windows.Controls.Primitives.UniformGrid { Rows = 1, Margin = new(22, 0, 22, 0) };
            foreach (var cell in cells) row.Children.Add(new Border { Child = LoopLook.Text(cell, 12.5, head ? LoopLook.Ink2 : LoopLook.Ink, head ? FontWeights.SemiBold : null), Padding = new(6, 5, 6, 6), BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1), ToolTip = cell.Length > 24 ? cell : null });
            return row;
        }
        var list = new LoopList(item => { using var dark = LoopLook.As(true); return item is Line line ? Row(line.Cells, false) : Row((string[])item, true); });
        list.Show(rows);
        return list;
    }
    private sealed record Line(string[] Cells);

    private async Task Mesh(CancellationToken token)
    {
        using (LoopLook.As(true)) Put(LoopParts.Loading("Loading the model…"));
        var mesh = await Task.Run(() => LoopMesh.Read(File.ReadAllBytes(file), source.Extension), token);
        if (mesh == null) throw new ApiException(422, "This model has no shapes Lasso can draw.");
        token.ThrowIfCancellationRequested();
        var view = new LoopMeshView(mesh, source.Extension is "stl" or "ply");
        Put(view);
        Hint(view.Reset, LoopFiles.Hint(LoopViewer.Mesh)!);
    }

    // MARK: Pictures, film and everything else

    private async Task Picture(CancellationToken token)
    {
        var picture = await Task.Run(() => PreviewPane.Bitmap(File.ReadAllBytes(file)), token);
        var image = new Image { Source = picture, Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly, Margin = new(20) };
        RenderOptions.SetBitmapScalingMode(image, BitmapScalingMode.HighQuality);
        var zoom = new ScaleTransform(1, 1);
        var moved = new TranslateTransform();
        image.RenderTransform = new TransformGroup { Children = { zoom, moved } };
        image.RenderTransformOrigin = new(0.5, 0.5);
        var frame = new Border { Child = image, Background = Brushes.Transparent, ClipToBounds = true };
        Point? from = null;
        frame.MouseWheel += (_, e) => { zoom.ScaleX = zoom.ScaleY = Math.Clamp(zoom.ScaleX * Math.Pow(1.0015, e.Delta), 1, 12); if (zoom.ScaleX == 1) moved.X = moved.Y = 0; e.Handled = true; };
        frame.MouseLeftButtonDown += (_, e) => { if (e.ClickCount == 2) { zoom.ScaleX = zoom.ScaleY = 1; moved.X = moved.Y = 0; return; } from = e.GetPosition(frame); frame.CaptureMouse(); };
        frame.MouseMove += (_, e) => { if (from is not { } start || zoom.ScaleX == 1) return; var to = e.GetPosition(frame); moved.X += to.X - start.X; moved.Y += to.Y - start.Y; from = to; };
        frame.MouseLeftButtonUp += (_, _) => { from = null; frame.ReleaseMouseCapture(); };
        Put(frame);
    }

    private void Media()
    {
        using var dark = LoopLook.As(true);
        var player = new MediaElement { LoadedBehavior = MediaState.Manual, UnloadedBehavior = MediaState.Close, ScrubbingEnabled = true, Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly, Margin = new(16) };
        var playing = false;
        var symbol = Theme.Icon("\uE768", 16, LoopLook.Ink);
        var time = LoopLook.Text("0:00", 12, LoopLook.Ink2);
        var place = new Slider { Minimum = 0, Maximum = 1, VerticalAlignment = VerticalAlignment.Center, IsMoveToPointEnabled = true, Focusable = false };
        var clock = new global::System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        var moving = false;
        void Toggle() { playing = !playing; if (playing) { player.Play(); clock.Start(); } else { player.Pause(); clock.Stop(); } symbol.Text = playing ? "\uE769" : "\uE768"; }
        void Tell() { if (!player.NaturalDuration.HasTimeSpan) return; var all = player.NaturalDuration.TimeSpan; place.Maximum = all.TotalSeconds; if (!moving) place.Value = player.Position.TotalSeconds; time.Text = $"{player.Position:m\\:ss} / {all:m\\:ss}"; }
        clock.Tick += (_, _) => Tell();
        player.MediaOpened += (_, _) => { player.Play(); if (!playing) player.Pause(); Tell(); };
        player.MediaEnded += (_, _) => { if (playing) Toggle(); player.Position = TimeSpan.Zero; Tell(); };
        player.MediaFailed += (_, e) => { clock.Stop(); using var held = LoopLook.As(true); if (!System(false)) Nothing("Windows can’t play this file. Edit opens it in its own app."); };
        place.ValueChanged += (_, e) => { if (!place.IsMouseOver || Mouse.LeftButton != MouseButtonState.Pressed) return; moving = true; player.Position = TimeSpan.FromSeconds(e.NewValue); moving = false; Tell(); };
        player.Source = new(file, UriKind.Absolute);
        var play = LoopLook.Clickable(symbol, Toggle, "Play or pause");
        (play.Width, play.Height) = (34, 30);
        var bar = LoopParts.Row([play], place, [time], 10);
        bar.Margin = new(16, 0, 16, 12);
        SetDock(bar, Dock.Bottom);
        var body = new DockPanel { Children = { bar, player } };
        held.Add(new Ending(() => { clock.Stop(); player.Close(); }));
        Put(body);
    }

    private sealed class Ending(Action end) : IDisposable { public void Dispose() => end(); }

    private async Task Other(CancellationToken token)
    {
        if (source.Extension is "gdoc" or "gsheet" or "gslides" or "gdraw" or "gform" && LoopFiles.GooglePage(source.Extension, await File.ReadAllTextAsync(file, token)) is { } page)
        {
            using var dark = LoopLook.As(true);
            Put(LoopParts.Empty("\uE774", source.Name, $"This file stands for a page kept in {page.App}.", LoopLook.Button("Open in " + page.App, () => SourceOpener.OpenWeb(page.Page.AbsoluteUri), true)));
            return;
        }
        if (source.Extension == "svg") { Vector(); return; }
        if (LoopFiles.CadNote(source, null) is { } cad) { using var dark = LoopLook.As(true); if (!System(false)) Nothing(cad); else Say(cad); return; }
        if (System(false)) return;
        await Kept(await store.ShareTarget(source, token), null, token);
    }

    /// <summary>An SVG drawn with scripts and the network off, since a file can hold either.</summary>
    private void Vector()
    {
        var web = new Microsoft.Web.WebView2.Wpf.WebView2 { DefaultBackgroundColor = global::System.Drawing.Color.White };
        held.Add(web);
        Put(web);
        _ = Start();
        async Task Start()
        {
            try
            {
                var place = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, HostPaths.Browser);
                await web.EnsureCoreWebView2Async(place);
                web.CoreWebView2.Settings.IsScriptEnabled = false;
                web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = web.CoreWebView2.Settings.AreDevToolsEnabled = web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                web.CoreWebView2.AddWebResourceRequestedFilter("*", Microsoft.Web.WebView2.Core.CoreWebView2WebResourceContext.All);
                web.CoreWebView2.WebResourceRequested += (_, e) => { if (!e.Request.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) e.Response = place.CreateWebResourceResponse(null, 403, "Blocked", ""); };
                web.CoreWebView2.NewWindowRequested += (_, e) => e.Handled = true;
                var bytes = await File.ReadAllBytesAsync(file, closing.Token);
                web.NavigateToString($"<!doctype html><meta charset=utf-8><style>html,body{{margin:0;height:100%;background:#fff}}img{{width:100%;height:100%;object-fit:contain}}</style><img src=\"data:image/svg+xml;base64,{Convert.ToBase64String(bytes)}\">");
                web.CoreWebView2.NavigationStarting += (_, e) => e.Cancel = true;
            }
            catch (Exception error) when (error is COMException or IOException or InvalidOperationException or OperationCanceledException or ArgumentException or Microsoft.Web.WebView2.Core.WebView2RuntimeNotFoundException)
            { if (!closing.IsCancellationRequested) { using var dark = LoopLook.As(true); Nothing("This picture couldn’t be drawn. Edit opens it in its own app."); } }
        }
    }

    /// <summary>What File Explorer's own preview pane would show, where Windows has a previewer for the file.</summary>
    private bool System(bool keepsBar)
    {
        if (ShellPreview.Handler(Path.GetExtension(file)) is not { } handler) return false;
        if (!keepsBar) Bar();
        var view = new ShellPreview(handler, file);
        view.Failed += () => { using var dark = LoopLook.As(true); Nothing("Windows couldn’t preview this file. Edit opens it in its own app."); };
        held.Add(view);
        Put(view);
        Say(null);
        return true;
    }
}

/// <summary>A solid lit from three sides, turned by dragging. Mirrors LoopSceneView.</summary>
internal sealed class LoopMeshView : Border
{
    private readonly PerspectiveCamera camera = new() { FieldOfView = 35 };
    private readonly Point3D middle;
    private readonly double size;
    private double azimuth, elevation, distance;
    private Vector3D moved;
    private Point? last;

    internal LoopMeshView(LoopMesh mesh, bool standing)
    {
        Background = Brushes.Transparent;
        var points = new Point3DCollection(mesh.Points.Length / 3);
        // Printers' files stand on Z; a scene stands on Y.
        for (var i = 0; i + 2 < mesh.Points.Length; i += 3) points.Add(standing ? new(mesh.Points[i], mesh.Points[i + 2], -mesh.Points[i + 1]) : new(mesh.Points[i], mesh.Points[i + 1], mesh.Points[i + 2]));
        var shape = new MeshGeometry3D { Positions = points, TriangleIndices = new(mesh.Corners) };
        shape.Freeze();
        var skin = new MaterialGroup { Children = { new DiffuseMaterial(Theme.Solid(0xFF9E9E9E)), new SpecularMaterial(Theme.Solid(0xFF4A4A4A), 24) } };
        var scene = new Model3DGroup { Children = { new GeometryModel3D(shape, skin) { BackMaterial = skin }, new AmbientLight(Color.FromRgb(56, 56, 56)), new DirectionalLight(Color.FromRgb(225, 225, 225), new(-0.6, -1, -0.8)), new DirectionalLight(Color.FromRgb(70, 70, 70), new(1, -0.3, 0.6)) } };
        var bounds = shape.Bounds;
        middle = new(bounds.X + bounds.SizeX / 2, bounds.Y + bounds.SizeY / 2, bounds.Z + bounds.SizeZ / 2);
        size = Math.Max(1e-6, Math.Max(bounds.SizeX, Math.Max(bounds.SizeY, bounds.SizeZ)));
        Child = new Viewport3D { Camera = camera, Children = { new ModelVisual3D { Content = scene } } };
        MouseLeftButtonDown += (_, e) => { if (e.ClickCount == 2) { Reset(); return; } Begin(e); };
        MouseRightButtonDown += (_, e) => Begin(e);
        MouseMove += Drag;
        MouseLeftButtonUp += (_, _) => End();
        MouseRightButtonUp += (_, _) => End();
        MouseWheel += (_, e) => { distance = Math.Clamp(distance * Math.Pow(0.9987, e.Delta), size * 0.05, size * 30); Place(); e.Handled = true; };
        Reset();
    }

    internal void Reset() { (azimuth, elevation, distance, moved) = (0.7, 0.46, size * 2.35, new()); Place(); }
    private void Begin(MouseEventArgs e) { last = e.GetPosition(this); CaptureMouse(); }
    private void End() { last = null; ReleaseMouseCapture(); }

    private void Drag(object sender, MouseEventArgs e)
    {
        if (last is not { } from) return;
        var to = e.GetPosition(this);
        last = to;
        if (e.RightButton == MouseButtonState.Pressed)
        {
            var right = Vector3D.CrossProduct(camera.LookDirection, camera.UpDirection);
            right.Normalize();
            var up = Vector3D.CrossProduct(right, camera.LookDirection);
            up.Normalize();
            var scale = distance * 0.63 / Math.Max(1, ActualHeight);
            moved += right * (from.X - to.X) * scale + up * (to.Y - from.Y) * scale;
        }
        else { azimuth -= (to.X - from.X) * 0.008; elevation = Math.Clamp(elevation + (to.Y - from.Y) * 0.008, -1.55, 1.55); }
        Place();
    }

    private void Place()
    {
        var away = new Vector3D(Math.Cos(elevation) * Math.Sin(azimuth), Math.Sin(elevation), Math.Cos(elevation) * Math.Cos(azimuth)) * distance;
        (camera.Position, camera.LookDirection, camera.UpDirection) = (middle + moved + away, -away, new(0, 1, 0));
        (camera.NearPlaneDistance, camera.FarPlaneDistance) = (Math.Max(size * 0.001, distance * 0.01), distance + size * 40);
    }
}

/// <summary>Hosts the previewer File Explorer uses for a kind of file.</summary>
internal sealed class ShellPreview(Guid handler, string file) : HwndHost
{
    private const string PreviewKey = "{8895b1c6-b41f-4c1c-a562-0d564250836f}";
    [StructLayout(LayoutKind.Sequential)] private struct Area { public int Left, Top, Right, Bottom; }
    [ComImport, Guid("8895b1c6-b41f-4c1c-a562-0d564250836f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPreviewHandler
    {
        [PreserveSig] int SetWindow(IntPtr window, ref Area area);
        [PreserveSig] int SetRect(ref Area area);
        [PreserveSig] int DoPreview();
        [PreserveSig] int Unload();
        [PreserveSig] int SetFocus();
        [PreserveSig] int QueryFocus(out IntPtr window);
        [PreserveSig] int TranslateAccelerator(IntPtr message);
    }
    [ComImport, Guid("b7d14566-0509-4cce-a71f-0a554233bd9b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IInitializeWithFile { [PreserveSig] int Initialize([MarshalAs(UnmanagedType.LPWStr)] string file, uint mode); }
    [ComImport, Guid("b824b49d-22ac-4161-ac8a-9916e8fa3f7f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IInitializeWithStream { [PreserveSig] int Initialize(IStream stream, uint mode); }
    [ComImport, Guid("7f73be3f-fb79-493c-a6c7-7ee14e245841"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IInitializeWithItem { [PreserveSig] int Initialize([MarshalAs(UnmanagedType.IUnknown)] object item, uint mode); }
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] private static extern int SHCreateStreamOnFileEx(string file, uint mode, uint attributes, bool create, IStream? template, out IStream stream);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern int SHCreateItemFromParsingName(string path, IntPtr bind, ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object item);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateWindowExW(uint extended, string kind, string? name, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr module, IntPtr extra);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Area area);

    private IPreviewHandler? previewer;
    private IStream? stream;
    internal event Action? Failed;

    internal static Guid? Handler(string extension)
    {
        if (extension.Length < 2) return null;
        string? Read(string key) { try { using var opened = Registry.ClassesRoot.OpenSubKey($@"{key}\shellex\{PreviewKey}"); return opened?.GetValue(null) as string; } catch (Exception error) when (error is global::System.Security.SecurityException or UnauthorizedAccessException or IOException) { return null; } }
        string? kind;
        try { using var named = Registry.ClassesRoot.OpenSubKey(extension); kind = named?.GetValue(null) as string; } catch (Exception error) when (error is global::System.Security.SecurityException or UnauthorizedAccessException or IOException) { kind = null; }
        return Guid.TryParse(Read(extension) ?? (kind is { Length: > 0 } ? Read(kind) : null) ?? Read($@"SystemFileAssociations\{extension}"), out var id) ? id : null;
    }

    protected override HandleRef BuildWindowCore(HandleRef parent)
    {
        var window = CreateWindowExW(0, "static", null, 0x40000000 | 0x10000000 | 0x02000000, 0, 0, 100, 100, parent.Handle, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        Dispatcher.BeginInvoke(() => Begin(window), global::System.Windows.Threading.DispatcherPriority.Background);
        return new(this, window);
    }

    private void Begin(IntPtr window)
    {
        try
        {
            var made = Activator.CreateInstance(Type.GetTypeFromCLSID(handler, true)!)!;
            previewer = (IPreviewHandler)made;
            // Read only, so the previewer can never change the file.
            var ready = -1;
            if (made is IInitializeWithStream streamed && SHCreateStreamOnFileEx(file, 0x40, 0x80, false, null, out stream!) == 0) ready = streamed.Initialize(stream, 0);
            if (ready != 0 && made is IInitializeWithItem item) { var kind = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"); if (SHCreateItemFromParsingName(file, IntPtr.Zero, ref kind, out var shell) == 0) ready = item.Initialize(shell, 0); }
            if (ready != 0 && made is IInitializeWithFile named) ready = named.Initialize(file, 0);
            GetClientRect(window, out var area);
            if (ready != 0 || previewer.SetWindow(window, ref area) < 0 || previewer.SetRect(ref area) < 0 || previewer.DoPreview() < 0) { End(); Failed?.Invoke(); }
        }
        catch (Exception error) when (error is COMException or InvalidCastException or TypeLoadException or global::System.Reflection.TargetInvocationException or IOException)
        { HostPaths.Log("Preview: " + error.Message); End(); Failed?.Invoke(); }
    }

    protected override void OnWindowPositionChanged(Rect place)
    {
        base.OnWindowPositionChanged(place);
        if (previewer == null || !GetClientRect(Handle, out var area)) return;
        previewer.SetRect(ref area);
    }

    private void End()
    {
        if (previewer != null) { try { previewer.Unload(); } catch (COMException) { } Marshal.FinalReleaseComObject(previewer); previewer = null; }
        if (stream != null) { Marshal.ReleaseComObject(stream); stream = null; }
    }

    protected override void DestroyWindowCore(HandleRef window) { End(); DestroyWindow(window.Handle); }
}
