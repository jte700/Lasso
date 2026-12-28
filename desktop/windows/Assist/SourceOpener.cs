using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Lasso.Windows.Core;
using Microsoft.Win32;

namespace Lasso.Windows.Assist;

/// <summary>
/// Opens a source where it was cited: the cell in Excel, the words in Word, the slide in PowerPoint,
/// the page of a PDF, the line in a code editor. Mirrors SourceOpener.swift. A source is only ever
/// read, so nothing here runs one (<see cref="OpenRules"/>).
/// </summary>
internal static class SourceOpener
{
    private static Dictionary<string, string> links = new(StringComparer.OrdinalIgnoreCase);
    private static string? linksRevision;

    /// <summary>Files kept for connected apps open on those apps' websites.</summary>
    internal static async Task RefreshLinks(LassoApi api, string revision)
    {
        if (revision == linksRevision) return;
        linksRevision = revision;
        try
        {
            var listed = (await api.GetAsync("api/connections/links")).Get("links");
            if (listed.IsObject()) links = listed.EnumerateObject().Where(entry => entry.Value.ToString().StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                .ToDictionary(entry => Path.GetFullPath(entry.Name), entry => entry.Value.ToString(), StringComparer.OrdinalIgnoreCase);
        }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is ArgumentException) { linksRevision = null; }
    }

    internal static bool OpenWeb(string address) => Uri.TryCreate(address, UriKind.Absolute, out var url) && url.Scheme is "http" or "https" && Start(new(url.AbsoluteUri) { UseShellExecute = true });
    internal static bool MayOpen(string file) => !OpenRules.IsProgram(file) && Path.IsPathFullyQualified(file) && !file.StartsWith(@"\\?\", StringComparison.Ordinal);
    internal static bool Reveal(string file) => File.Exists(file) || Directory.Exists(file) ? Start(new("explorer.exe", $"/select,\"{file}\"")) : false;
    internal static bool OpenFolder(string folder) => Directory.Exists(folder) && Start(new(folder) { UseShellExecute = true });

    private static bool Start(ProcessStartInfo start)
    {
        try { using var _ = Process.Start(start); return true; }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException or FileNotFoundException) { HostPaths.Log("Open: " + error.Message); return false; }
    }

    internal static bool Open(string file, OpenTarget? at)
    {
        file = Path.GetFullPath(file);
        if (links.TryGetValue(file, out var web) && OpenWeb(web)) return true;
        if (!MayOpen(file) || !File.Exists(file)) return false;
        var handler = ProgramFor(file);
        var script = OpenRules.IsScript(file);
        var name = Path.GetFileName(handler ?? "").ToLowerInvariant();
        switch (name)
        {
            case "excel.exe" when at is { Sheet: not null } or { Cell: not null }: Office(file, () => Excel(file, at!)); return true;
            case "winword.exe" when at?.Text != null || at?.Page != null: Office(file, () => Word(file, at!)); return true;
            case "powerpnt.exe" when at?.Slide != null: Office(file, () => PowerPoint(file, at!.Slide!.Value)); return true;
            case "acrobat.exe" or "acrord32.exe" when at?.Page is { } page: return Launch(handler!, "/A", $"page={page}", file) || Default(file);
            case "sumatrapdf.exe" when at?.Page is { } page: return Launch(handler!, "-page", $"{page}", file) || Default(file);
            case "msedge.exe" or "chrome.exe" or "firefox.exe" or "brave.exe" or "vivaldi.exe" when at?.Page is { } page && file.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase):
                return Launch(handler!, new Uri(file).AbsoluteUri + $"#page={page}") || Default(file);
            case "code.exe" or "cursor.exe" or "code - insiders.exe" when at?.Line is { } line: return Launch(handler!, "--goto", $"{file}:{line}") || !script && Default(file);
            case "notepad++.exe" when at?.Line is { } line: return Launch(handler!, $"-n{line}", file) || !script && Default(file);
            case "vlc.exe" when at?.Time is { } time: return Launch(handler!, $"--start-time={time.ToString("0.##", CultureInfo.InvariantCulture)}", file) || Default(file);
        }
        if (script) return handler != null && IsText(file) && Launch(handler, file);
        if (Default(file)) return true;
        // A file no program is set for, that is only text, opens in Notepad.
        return IsText(file) && Launch(Path.Combine(Environment.SystemDirectory, "notepad.exe"), file);
    }

    private static bool Default(string file) => Start(new(file) { UseShellExecute = true });
    private static bool Launch(string program, params string[] arguments)
    {
        var start = new ProcessStartInfo(program) { UseShellExecute = false };
        foreach (var argument in arguments) start.ArgumentList.Add(argument);
        return Start(start);
    }

    private static bool IsText(string file)
    {
        try { using var stream = File.OpenRead(file); var head = new byte[4096]; var read = stream.Read(head); return read > 0 && Array.IndexOf(head, (byte)0, 0, read) < 0; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return false; }
    }

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] private static extern uint AssocQueryStringW(uint flags, uint kind, string association, string? extra, [Out] char[]? result, ref uint length);
    /// <summary>The program Windows opens a kind of file with.</summary>
    internal static string? Handler(string extension)
    {
        uint length = 1024;
        var text = new char[length];
        return extension.Length > 1 && AssocQueryStringW(0, 2, extension, "open", text, ref length) == 0 && length > 1 ? new string(text, 0, (int)length - 1) : null;
    }

    /// <summary>The program a file opens in here, which for a script is an editor and never what runs it.</summary>
    internal static string? ProgramFor(string file) => OpenRules.Program(file, Handler(Path.GetExtension(file)), Installed);

    /// <summary>Where a program is installed, from what it told Windows.</summary>
    internal static string? Installed(string name)
    {
        try
        {
            foreach (var root in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                using var paths = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + name);
                if ((paths?.GetValue(null) as string)?.Trim('"') is { Length: > 0 } found && File.Exists(found)) return found;
            }
            using var command = Registry.ClassesRoot.OpenSubKey($@"Applications\{name}\shell\open\command");
            if (command?.GetValue(null) is string line)
            {
                var program = line.StartsWith('"') ? line[1..].Split('"')[0] : line.Split(" ")[0];
                if (File.Exists(program)) return program;
            }
        }
        catch (Exception error) when (error is System.Security.SecurityException or UnauthorizedAccessException or IOException) { }
        var own = Path.Combine(Environment.SystemDirectory, name);
        return File.Exists(own) ? own : null;
    }

    // MARK: Office, asked to go to the place

    /// <summary>Runs an Office step on a thread of its own, since a first start takes seconds. The file still opens when it fails.</summary>
    private static void Office(string file, Action go)
    {
        var thread = new Thread(() =>
        {
            for (var attempt = 0; ; attempt++)
            {
                try { go(); return; }
                // Office turns calls away while it is starting or has a dialog up.
                catch (COMException error) when (error.HResult is unchecked((int)0x80010001) or unchecked((int)0x8001010A) && attempt < 20) { Thread.Sleep(300); }
                catch (Exception error) when (error is COMException or InvalidCastException or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException or InvalidOperationException)
                { HostPaths.Log("Opened the source, but not at the cited place: " + error.Message); Default(file); return; }
            }
        }) { IsBackground = true, Name = "Lasso opens a source" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }

    private static dynamic Program(string name) => DocumentPath.Running(name) ?? Activator.CreateInstance(Type.GetTypeFromProgID(name) ?? throw new InvalidOperationException(name + " is not installed."))!;
    private static bool Same(string left, string right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

    private static void Front(IntPtr window) { if (window != IntPtr.Zero) AssistNative.SetForegroundWindow(window); }

    private static void Excel(string file, OpenTarget at)
    {
        var excel = Program("Excel.Application");
        dynamic? book = null;
        foreach (dynamic open in excel.Workbooks) if (Same((string)open.FullName, file)) book = open;
        book ??= excel.Workbooks.Open(file);
        excel.Visible = true;
        excel.UserControl = true;
        book!.Activate();
        dynamic sheet = book.ActiveSheet;
        if (at.Sheet != null) foreach (dynamic listed in book.Worksheets) if (Same((string)listed.Name, at.Sheet)) sheet = listed;
        sheet.Activate();
        if (at.Cell != null) excel.Goto(sheet.Range[at.Cell], true);
        Front(new IntPtr((int)excel.Hwnd));
    }

    private static void Word(string file, OpenTarget at)
    {
        var word = Program("Word.Application");
        dynamic? document = null;
        foreach (dynamic open in word.Documents) if (Same((string)open.FullName, file)) document = open;
        document ??= word.Documents.Open(file);
        word.Visible = true;
        document!.Activate();
        dynamic range = document.Content;
        var found = false;
        // Word looks for at most 255 characters, so a long passage is found by how it begins.
        if (at.Text is { } text)
        {
            var words = text.Split('\n', '\r')[0];
            if (words.Length > 200) words = words[..200];
            for (var i = 0; i < at.Occurrence; i++) { found = range.Find.Execute(FindText: words.Replace("^", "^^"), MatchCase: true, Forward: true, Wrap: 0); if (!found) break; if (i < at.Occurrence - 1) range.Collapse(0); }
        }
        if (found) { range.Select(); word.ActiveWindow.ScrollIntoView(range, true); }
        else if (at.Page is { } page) word.Selection.GoTo(1, 1, page);
        word.Activate();
    }

    private static void PowerPoint(string file, int slide)
    {
        var program = Program("PowerPoint.Application");
        program.Visible = -1;
        dynamic? deck = null;
        foreach (dynamic open in program.Presentations) if (Same((string)open.FullName, file)) deck = open;
        deck ??= program.Presentations.Open(file);
        if (slide <= (int)deck!.Slides.Count) deck.Windows[1].View.GotoSlide(slide);
        program.Activate();
    }
}
