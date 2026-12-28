using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>Asks people to look at some files: who, then what. Mirrors LoopNewReview.</summary>
internal sealed class LoopNewReview : Grid
{
    private const int Listed = 200;
    private readonly LoopStore store;
    private readonly LoopReviewDesk desk;
    private readonly Action closed;
    private readonly LoopDirectory[] folders;
    private readonly List<Reviewer> people = [];
    private readonly HashSet<string> chosen = [];
    private readonly Border card = new() { Width = 540, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(18), Padding = new(24) };
    private LoopDirectory? folder;
    private string priority = "medium", title = "", note = "", search = "", address = "";
    private bool writing, creating;
    private string? failure;

    internal LoopNewReview(LoopStore store, LoopReviewDesk desk, string? directory, string? path, Action closed)
    {
        (this.store, this.desk, this.closed) = (store, desk, closed);
        folders = store.Overview.Directories.Where(each => each is { Active: true, IsApp: false }).ToArray();
        folder = folders.FirstOrDefault(each => each.Id == directory) ?? folders.FirstOrDefault();
        if (path != null && folder?.Id == directory) chosen.Add(path);
        Background = Theme.Solid(0x80000000);
        (Focusable, FocusVisualStyle) = (true, null);
        MouseLeftButtonDown += (_, e) => { if (e.OriginalSource == this && chosen.Count == 0 && title.Length == 0) closed(); };
        KeyDown += (_, e) => { if (e.Key != Key.Escape) return; e.Handled = true; if (writing) Turn(false); else closed(); };
        Children.Add(card);
        Draw();
    }

    private void Turn(bool to) { writing = to; Draw(); }

    private void Draw()
    {
        using var dark = LoopLook.As(true);
        card.MaxHeight = double.PositiveInfinity;
        card.Child = writing ? Writing() : Adding();
    }

    private static UIElement Foot(params UIElement?[] parts) { var foot = LoopParts.Across(8, parts); foot.HorizontalAlignment = HorizontalAlignment.Right; return foot; }
    private static TextBlock Label(string text) => LoopLook.Text(text, 12, LoopLook.Ink3, FontWeights.Medium);

    // MARK: Who

    private UIElement Adding()
    {
        var (frame, box) = LoopParts.Field("name@company.com", address, "\uE715");
        Border add = null!;
        void Add()
        {
            if (!Reviewer.IsAddress(box.Text)) return;
            var person = Reviewer.From(box.Text);
            if (people.All(each => each.Email != person.Email)) people.Add(person);
            address = "";
            Draw();
        }
        add = LoopLook.Button("Add", Add);
        void Tell()
        {
            address = box.Text;
            var known = people.Any(person => person.Email == box.Text.Trim().ToLowerInvariant());
            add.IsEnabled = Reviewer.IsAddress(box.Text) && !known;
            add.Opacity = add.IsEnabled ? 1 : 0.45;
        }
        box.TextChanged += (_, _) => Tell();
        box.KeyDown += (_, e) => { if (e.Key != Key.Enter) return; e.Handled = true; if (box.Text.Trim().Length == 0) Turn(true); else Add(); };
        box.Loaded += (_, _) => box.Focus();
        Tell();
        var faces = new WrapPanel();
        foreach (var person in people)
        {
            var chip = LoopLook.Clickable(LoopParts.Across(7, Faces.View(person.Name, 22), LoopLook.Text(person.Name, 12.5), Theme.Icon("\uE711", 8, LoopLook.Ink3)), () => { people.Remove(person); Draw(); }, $"Remove {person.Email}");
            (chip.Padding, chip.CornerRadius, chip.Margin) = (new(5, 3, 10, 4), new(14), new(0, 0, 6, 6));
            faces.Children.Add(new Border { Child = chip, Background = LoopLook.Raise, CornerRadius = new(14), Margin = new(0, 0, 6, 6) });
            chip.Margin = new(0);
        }
        return LoopParts.Down(16, LoopLook.Text("Add Reviewers", 17, weight: FontWeights.SemiBold), LoopParts.Row([], frame, [add]),
            LoopParts.Down(8, Label(people.Count == 0 ? "No reviewers yet" : LoopFormat.Of(people.Count, "reviewer")), people.Count > 0 ? faces : null),
            LoopLook.Text("Reviewers are recorded in this review for local tracking. Lasso doesn’t send emails or invitations yet.", 12, LoopLook.Ink3, wrap: true),
            Foot(LoopLook.Button("Cancel", closed), LoopLook.Button("Next", () => { if (Reviewer.IsAddress(box.Text)) Add(); Turn(true); }, true)));
    }

    // MARK: What

    private UIElement Writing()
    {
        var (titleFrame, titleBox) = LoopParts.Field("What should be looked at, e.g. Check the Q3 figures", title);
        var (noteFrame, noteBox) = LoopParts.Field("Anything reviewers should know (optional)", note, wraps: true);
        (noteBox.MinHeight, noteBox.MaxHeight) = (44, 100);
        Border create = null!;
        void Tell() { create.IsEnabled = !creating && folder != null && chosen.Count > 0 && title.Trim().Length > 0; create.Opacity = create.IsEnabled ? 1 : 0.45; }
        create = LoopLook.Button(creating ? "Creating…" : "Create Review", Create, true);
        titleBox.TextChanged += (_, _) => { title = titleBox.Text; Tell(); };
        noteBox.TextChanged += (_, _) => note = noteBox.Text;
        if (title.Length == 0) titleBox.Loaded += (_, _) => titleBox.Focus();
        var who = LoopLook.Clickable(LoopLook.Text(people.Count == 0 ? "No reviewers. Add some" : "Reviewers: " + ReviewWords.ReviewerNames(people), 12.5, LoopLook.Sky), () => Turn(false), "Change the reviewers");
        (who.Padding, who.HorizontalAlignment) = (new(0, 1, 0, 2), HorizontalAlignment.Left);
        var ranks = LoopParts.MenuButton(LoopFormat.Capitalized(priority), () => new[] { "low", "medium", "high" }.Select(each => new LoopMenu.Item(LoopFormat.Capitalized(each), () => { priority = each; Draw(); }, Ticked: priority == each)), "Priority");
        var where = folders.Length <= 1 || folder == null ? null : LoopParts.MenuButton(folder.Name, () => folders.Select(each => new LoopMenu.Item(each.Name, () => { if (each.Id == folder?.Id) return; folder = each; chosen.Clear(); Draw(); }, Ticked: each.Id == folder?.Id)), "Folder");
        Tell();
        return LoopParts.Down(14, LoopLook.Text("New Review", 17, weight: FontWeights.SemiBold), who, LoopParts.Down(6, Label("Title"), titleFrame),
            LoopParts.Across(18, LoopParts.Across(8, Label("Priority"), ranks), where == null ? null : LoopParts.Across(8, Label("Folder"), where)), Files(Tell), LoopParts.Down(6, Label("Note"), noteFrame),
            failure == null ? null : LoopLook.Text(failure, 12.5, LoopLook.Bad, wrap: true), Foot(LoopLook.Button("Back", () => Turn(false)), create));
    }

    private UIElement Files(Action told)
    {
        var count = Label("");
        var rows = new LoopList(item => Row((LoopSource)item)) { Height = 220 };
        var (frame, box) = LoopParts.Field("Search files", search, "\uE721");
        var under = LoopLook.Text("", 12, LoopLook.Ink3, wrap: true);
        // Those ticked already stay on top while the list is open, and do not jump about as more are.
        var first = chosen.ToHashSet();
        var all = store.Overview.Sources.Where(source => source.DirectoryId == folder?.Id).OrderBy(source => first.Contains(source.Path) ? 0 : 1).ThenByDescending(source => source.ModifiedAt ?? DateTimeOffset.MinValue).ToArray();
        void Count() => count.Text = chosen.Count == 0 ? "Files" : $"Files · {LoopFormat.Count(chosen.Count)} chosen";
        void Fill()
        {
            var words = search.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            var found = all.Where(source => words.All(word => source.Path.Contains(word, StringComparison.CurrentCultureIgnoreCase))).ToArray();
            rows.Show(found.Take(Listed).ToList(), true);
            under.Text = all.Length == 0 ? "This folder has no files Lasso has read yet." : found.Length == 0 ? "No file is called that." : found.Length > Listed ? $"Showing {Listed} of {LoopFormat.Count(found.Length)} files · search to narrow" : "";
            under.Visibility = under.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        }
        UIElement Row(LoopSource source)
        {
            var tick = new CheckBox { IsChecked = chosen.Contains(source.Path), IsHitTestVisible = false, Focusable = false };
            var place = LoopLook.Text(source.Folder, 11.5, LoopLook.Ink3);
            var name = LoopLook.Text(source.Name, 12.5);
            name.TextTrimming = place.TextTrimming = TextTrimming.CharacterEllipsis;
            var row = LoopLook.Clickable(LoopParts.Row([tick, TypeIcon.View(source.Extension, 16)], LoopParts.Down(0, name, source.Folder.Length > 0 ? place : null), [LoopLook.Text(LoopFormat.Ago(source.ModifiedAt), 11.5, LoopLook.Ink3)]), () =>
            {
                if (!chosen.Remove(source.Path)) chosen.Add(source.Path);
                tick.IsChecked = chosen.Contains(source.Path);
                Count();
                told();
            }, source.Path);
            (row.Padding, row.CornerRadius) = (new(10, 5, 12, 6), new(7));
            return row;
        }
        box.TextChanged += (_, _) => { using var dark = LoopLook.As(true); search = box.Text; Fill(); };
        Count();
        Fill();
        return LoopParts.Down(6, count, frame, new Border { Child = rows, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(9), Background = LoopLook.Page, Padding = new(3) }, under);
    }

    private async void Create()
    {
        if (creating || folder == null || chosen.Count == 0 || title.Trim().Length == 0) return;
        (creating, failure) = (true, null);
        Draw();
        var made = await desk.Create(folder.Id, title.Trim(), note.Trim(), priority, [.. chosen], [.. people]);
        creating = false;
        if (made) { closed(); return; }
        failure = desk.Problem ?? "Lasso couldn’t create this review. Try again.";
        Draw();
    }
}
