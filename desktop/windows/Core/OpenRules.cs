using System;
using System.Collections.Generic;
using System.IO;

namespace Lasso.Windows.Core;

/// <summary>
/// What Windows would run rather than show. A source is only ever opened to be read, so a program is not
/// opened, and a script, which Lasso indexes as code, opens in an editor whatever Windows would run it with.
/// </summary>
public static class OpenRules
{
    private static readonly HashSet<string> Programs = new(StringComparer.OrdinalIgnoreCase)
    {
        ".exe", ".com", ".msi", ".msp", ".msu", ".mst", ".msix", ".appx", ".scr", ".pif", ".cpl", ".msc", ".lnk", ".url", ".website", ".scf", ".jar", ".app", ".scpt", ".pkg", ".dmg",
        ".gadget", ".application", ".appref-ms", ".chm", ".iso", ".img", ".vhd", ".vhdx", ".library-ms", ".search-ms", ".settingcontent-ms", ".diagcab", ".xll", ".job",
    };
    private static readonly HashSet<string> Scripts = new(StringComparer.OrdinalIgnoreCase)
    {
        ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".wsc", ".sct", ".hta", ".reg", ".inf", ".py", ".pyw", ".rb", ".pl", ".php", ".lua",
        ".tcl", ".ahk", ".au3", ".sh", ".bash", ".zsh", ".fish", ".command",
    };
    /// <summary>Editors that show a file and never run it, the ones people choose first.</summary>
    public static IReadOnlyList<string> Editors { get; } =
        ["Code.exe", "Cursor.exe", "Windsurf.exe", "Code - Insiders.exe", "VSCodium.exe", "zed.exe", "sublime_text.exe", "notepad++.exe", "notepad.exe"];

    public static bool IsProgram(string file) => Programs.Contains(Path.GetExtension(file));
    public static bool IsScript(string file) => Scripts.Contains(Path.GetExtension(file));
    public static bool IsEditor(string? program) => program != null && Name(program) is var name && Array.Exists([.. Editors], editor => editor.Equals(name, StringComparison.OrdinalIgnoreCase));
    // Windows paths, read the same on the computers the tests run on.
    private static string Name(string program) => program[(program.LastIndexOfAny(['\\', '/']) + 1)..];

    /// <summary>The program a kind of file opens in: Windows' own choice, except that a script needs an editor.</summary>
    public static string? Program(string file, string? windowsChoice, Func<string, string?> find)
    {
        if (IsProgram(file)) return null;
        if (!IsScript(file) || IsEditor(windowsChoice)) return windowsChoice;
        foreach (var editor in Editors) if (find(editor) is { } found) return found;
        return null;
    }
}
