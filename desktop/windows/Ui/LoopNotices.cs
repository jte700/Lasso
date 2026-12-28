using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>What is waiting on the person, from the bell. Mirrors LoopNotifications.</summary>
internal sealed class LoopNotices
{
    private readonly LoopStore store;
    private readonly Popup popup = new() { AllowsTransparency = true, StaysOpen = false, PopupAnimation = PopupAnimation.Fade };
    private readonly LoopList list;
    private readonly TextBox search;
    private readonly Border searchFrame, head = new();
    private int tab;

    internal LoopNotices(LoopStore store)
    {
        this.store = store;
        list = new(item => Row((LoopNotice)item)) { MaxHeight = 380, Padding = new(6) };
        (searchFrame, search) = LoopParts.Field("Search notifications", glyph: "\uE721");
        searchFrame.Margin = new(12, 0, 12, 8);
        search.TextChanged += (_, _) => Fill();
        var stack = new StackPanel { Width = 400, Children = { head, searchFrame, LoopLook.Rule(), list } };
        popup.Child = new Border { Child = stack, Background = Theme.Solid(0xFF1B1B19), BorderBrush = Theme.Solid(0x24F6F4EC), BorderThickness = new(1), CornerRadius = new(12), Margin = new(8) };
        popup.PreviewKeyDown += (_, e) => { if (e.Key == Key.Escape) { e.Handled = true; popup.IsOpen = false; } };
        store.Changed += () => { if (popup.IsOpen) Fill(); };
    }

    private List<LoopNotice> All => LoopNotice.All(store.Overview, store.Inbox.Items);

    internal FrameworkElement Bell(double size)
    {
        var waiting = All.Count;
        Border bell = null!;
        bell = LoopParts.Tool("\uEA8F", () => Open(bell), waiting == 0 ? "Nothing is waiting on you" : $"{LoopFormat.Count(waiting)} waiting on you", size);
        if (waiting == 0) return bell;
        var face = bell.Child;
        bell.Child = null;
        bell.Child = new Grid { Children = { face, new Ellipse { Width = 6, Height = 6, Fill = Brushes.White, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 5, 6, 0) } } };
        return bell;
    }

    private void Open(UIElement from)
    {
        popup.PlacementTarget = from;
        popup.Placement = PlacementMode.Bottom;
        LoopLook.Forced = true;
        Fill();
        popup.IsOpen = true;
        search.Focus();
    }

    private void Fill()
    {
        var all = All;
        (string Title, Func<LoopNotice, bool> Keeps)[] tabs = [("All", _ => true), ("Needs Review", notice => !notice.IsReview), ("Reviews", notice => notice.IsReview)];
        var choices = LoopParts.Choices(tabs.Select((each, index) => ($"{each.Title} {LoopFormat.Count(all.Count(each.Keeps))}", index == tab, (Action)(() => { tab = index; Fill(); }))).ToArray());
        var problems = all.Where(notice => !notice.IsReview).Select(notice => notice.Item!.Id).ToArray();
        var more = new List<FrameworkElement>();
        if (problems.Length > 0) more.Add(LoopParts.Tool("\uE894", () => store.Dismiss(problems), "Dismiss everything that needs review", 13));
        if (store.Overview.Dismissed > 0) more.Add(LoopParts.Tool("\uE7A7", store.RestoreDismissed, $"Restore {LoopFormat.Count(store.Overview.Dismissed)} dismissed", 13));
        var row = LoopParts.Row([choices], null, more);
        row.Margin = new(12, 12, 8, 10);
        head.Child = row;
        var shown = all.Where(tabs[tab].Keeps).Where(notice => notice.Matches(search.Text)).ToList<object>();
        if (shown.Count == 0) { var empty = (FrameworkElement)LoopParts.Empty("\uE73E", search.Text.Trim().Length > 0 ? "No Matches" : "Nothing Is Waiting", search.Text.Trim().Length > 0 ? "No notification has those words." : "Changed citations and edits to approve show up here."); empty.Margin = new(24, 40, 24, 40); shown.Add(empty); }
        list.Show(shown);
    }

    private UIElement Row(LoopNotice notice)
    {
        var mark = new Border { Width = 28, Height = 28, CornerRadius = new(14), Background = notice.IsReview ? Theme.Solid(0x268EC5F4) : Theme.Solid(0x26F5A623), Child = Theme.Icon(notice.IsReview ? "\uE8F2" : "\uE7BA", 13, notice.IsReview ? LoopLook.Sky : LoopParts.Busy) };
        var title = LoopLook.Text(notice.Title, 13, weight: FontWeights.SemiBold);
        var detail = LoopLook.Text(notice.Detail, 12, LoopLook.Ink2, wrap: true);
        detail.MaxHeight = 34;
        var place = LoopLook.Text(notice.Place, 11.5, LoopLook.Ink3);
        FrameworkElement[] tools = notice.Item is { } item ? [LoopParts.Tool("\uE711", () => store.Dismiss([item.Id]), "Dismiss", 10)] : [];
        var area = LoopLook.Clickable(LoopParts.Row([mark], LoopParts.Down(1, title, detail, place), tools, 10), () => { popup.IsOpen = false; store.Open(notice); }, notice.Title);
        (area.Padding, area.CornerRadius, area.ToolTip) = (new(8), new(9), null);
        return area;
    }
}
