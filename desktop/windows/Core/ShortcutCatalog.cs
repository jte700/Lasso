using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace Lasso.Windows.Core;

public sealed record ShortcutSection(string Title, string? Note, bool Advanced, IReadOnlyList<(string Action, string Keys)> Rows);

/// <summary>The shortcuts this app answers to, from the list the Mac and the website share.</summary>
public static class ShortcutCatalog
{
    public static ShortcutSection[] Windows(JsonElement json) => json.Items("sections").Where(section => section.Bool("macApp") != false)
        .Select(section => new ShortcutSection(section.Str("title") ?? "", section.Str("windowsNote") ?? section.Str("note"), section.Bool("advanced") == true,
            section.Items("shortcuts").Select(row => (row.Str("windowsAction") ?? row.Str("action") ?? "", row.Str("windows") ?? "")).Where(row => row.Item1.Length > 0 && row.Item2.Length > 0).ToArray()))
        .Where(section => section.Rows.Count > 0).ToArray();
}
