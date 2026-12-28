using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Text.Json;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>Every source in the folders that are on, to choose one by hand. Mirrors SourceChooser.swift.</summary>
internal sealed class SourceChooser : Window
{
    private const int Most = 300;
    private sealed record Entry(JsonElement Source, string Label, string Detail, string Document, string Search);
    private readonly LassoApi api;
    private readonly ComboBox documents = new() { Margin = new(0, 0, 0, 10), Padding = new(8, 5, 8, 5) };
    private readonly TextBox search = new() { Padding = new(8, 6, 8, 6), FontSize = 13 };
    private readonly ListBox list = new() { Margin = new(0, 10, 0, 10), BorderThickness = new(1) };
    private readonly TextBlock status = Theme.Text("", 11, Theme.Secondary);
    private readonly Button preview = new() { Content = "Preview Source", IsDefault = true, MinWidth = 120, Padding = new(12, 5, 12, 6), Margin = new(8, 0, 0, 0) };
    private Entry[] entries = [];
    private CancellationTokenSource loading = new();
    private Action<JsonElement?>? finished;
    private IntPtr host;
    private bool closing;

    internal SourceChooser(LassoApi api)
    {
        this.api = api;
        Title = "Choose a Source";
        (Width, Height, ResizeMode, Topmost, ShowInTaskbar) = (590, 430, ResizeMode.NoResize, true, false);
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Theme.Apply(this);
        System.Windows.Automation.AutomationProperties.SetName(documents, "Source document");
        System.Windows.Automation.AutomationProperties.SetName(search, "Search sources");
        var hint = Theme.Text("Find a row, value, or source", 13, Theme.Tertiary);
        hint.Margin = new(11, 7, 0, 0);
        hint.IsHitTestVisible = false;
        search.TextChanged += (_, _) => { hint.Visibility = search.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed; Filter(); };
        documents.SelectionChanged += (_, _) => Filter();
        list.SelectionChanged += (_, _) => preview.IsEnabled = list.SelectedItem != null;
        list.MouseDoubleClick += (_, _) => Accept();
        search.PreviewKeyDown += (_, e) =>
        {
            if (e.Key is not (Key.Up or Key.Down) || list.Items.Count == 0) return;
            e.Handled = true;
            list.SelectedIndex = Math.Clamp(list.SelectedIndex + (e.Key == Key.Down ? 1 : -1), 0, list.Items.Count - 1);
            list.ScrollIntoView(list.SelectedItem);
        };
        var cancel = new Button { Content = "Cancel", IsCancel = true, MinWidth = 80, Padding = new(12, 5, 12, 6) };
        cancel.Click += (_, _) => Finish(null);
        preview.Click += (_, _) => Accept();
        status.VerticalAlignment = VerticalAlignment.Center;
        var bar = new DockPanel();
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Children = { cancel, preview } };
        DockPanel.SetDock(buttons, Dock.Right);
        bar.Children.Add(buttons);
        bar.Children.Add(status);
        var find = new Grid { Children = { search, hint } };
        var layout = new DockPanel { Margin = new(18, 14, 18, 14) };
        DockPanel.SetDock(documents, Dock.Top);
        DockPanel.SetDock(find, Dock.Top);
        DockPanel.SetDock(bar, Dock.Bottom);
        foreach (UIElement part in new UIElement[] { documents, find, bar, list }) layout.Children.Add(part);
        Content = layout;
        Closing += (_, e) => { if (closing) return; e.Cancel = true; Finish(null); };
    }

    internal void Open(string? projectId, string? path, Action<JsonElement?> done)
    {
        finished = done;
        host = AssistNative.GetForegroundWindow();
        (entries, search.Text, status.Text, preview.IsEnabled) = ([], "", "Loading sources…", false);
        list.ItemsSource = null;
        documents.ItemsSource = new[] { "All Documents" };
        documents.SelectedIndex = 0;
        Show();
        Activate();
        search.Focus();
        _ = Load(projectId, path);
    }

    private async Task Load(string? projectId, string? path)
    {
        loading.Cancel();
        loading = new();
        var token = loading.Token;
        try
        {
            var root = await api.GetAsync("api/workspace/source-library", token);
            if (token.IsCancellationRequested) return;
            string Document(JsonElement source) => $"{source.Str("projectName") ?? "Directory"} · {source.Str("path")}";
            entries = root.Items("objects").Select(source => new Entry(source, source.Str("label") ?? "Source",
                    string.Join(" · ", new[] { source.Str("projectName"), source.Str("path"), source.Get("anchor").Str("column"), source.Str("valueText") }.Where(part => !string.IsNullOrEmpty(part))), Document(source),
                    string.Join(' ', source.Str("label"), source.Str("valueText"), source.Str("path"))))
                .OrderBy(entry => entry.Source.Str("path"), StringComparer.CurrentCultureIgnoreCase).ThenBy(entry => entry.Label, StringComparer.CurrentCultureIgnoreCase).ToArray();
            string[] names = ["All Documents", .. entries.Select(entry => entry.Document).Distinct()];
            var own = entries.FirstOrDefault(entry => entry.Source.Str("path") == path && entry.Source.Str("projectId") == projectId)?.Document;
            documents.ItemsSource = names;
            documents.SelectedIndex = own == null ? 0 : Array.IndexOf(names, own);
            Filter();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { if (!token.IsCancellationRequested) status.Text = "Sources could not be loaded. Close and try again."; }
    }

    private void Filter()
    {
        if (entries.Length == 0) return;
        var words = search.Text.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var found = entries.Where(entry => (documents.SelectedIndex <= 0 || entry.Document == (string)documents.SelectedItem) && words.All(word => entry.Search.Contains(word, StringComparison.CurrentCultureIgnoreCase))).ToArray();
        list.Background = Theme.Sunken;
        list.BorderBrush = Theme.Line;
        list.ItemsSource = found.Take(Most).Select(entry => new ListBoxItem
        {
            Tag = entry, Padding = new(8, 6, 8, 6), Content = new StackPanel { Children = { Theme.Text(entry.Label, 12, weight: FontWeights.Medium), Theme.Text(entry.Detail, 10.5, Theme.Secondary) } },
        }).ToArray();
        list.SelectedIndex = found.Length > 0 ? 0 : -1;
        status.Text = found.Length == 0 ? "No matching sources" : found.Length > Most ? "Showing 300 results. Search to narrow them." : $"{found.Length} sources · ↑↓ to select";
    }

    private void Accept() { if ((list.SelectedItem as ListBoxItem)?.Tag is Entry entry) Finish(entry.Source); }

    private void Finish(JsonElement? source)
    {
        if (!IsVisible) return;
        loading.Cancel();
        var done = finished;
        finished = null;
        Hide();
        // The keyboard goes back to the words before the card stands by them again.
        AssistNative.SetForegroundWindow(host);
        _ = Dispatcher.InvokeAsync(async () => { await Task.Delay(200); done?.Invoke(source); });
    }

    internal void Dismiss() { if (!IsVisible) return; finished = null; loading.Cancel(); Hide(); }
    internal void Shut() { closing = true; Close(); }
}
