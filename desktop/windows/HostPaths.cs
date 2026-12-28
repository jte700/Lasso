using System;
using System.IO;
using System.Collections.Generic;
using System.Text.Json;
using Lasso.Windows.Core;

namespace Lasso.Windows;

internal static class HostPaths
{
    // Align with CLI and AI hooks (%APPDATA%\Lasso\data), while preserving an
    // existing legacy %LOCALAPPDATA%\Lasso library if one is already present.
    private static readonly string RoamingRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Lasso");
    private static readonly string LegacyLocalRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Lasso");
    /// <summary>A scratch library to run on, as the server and the terminal command take one. Everything the app keeps goes inside it.</summary>
    private static readonly string? Scratch = Environment.GetEnvironmentVariable("LASSO_DATA_DIR") is { Length: > 0 } path && Path.IsPathFullyQualified(path) ? path : null;
    public static readonly string Root = Scratch != null ? Path.Combine(Scratch, "app") : File.Exists(Path.Combine(LegacyLocalRoot, "data", "timeline.sqlite"))
        && !File.Exists(Path.Combine(RoamingRoot, "data", "timeline.sqlite"))
        ? LegacyLocalRoot : RoamingRoot;
    public static readonly string Data = Scratch ?? Path.Combine(Root, "data");
    public static readonly string Logs = Path.Combine(Root, "logs");
    public static readonly string Browser = Path.Combine(Root, "WebView2");
    public static readonly string Settings = Path.Combine(Root, "settings.json");
    private static readonly object LogLock = new();

    public static void Initialize()
    {
        Directory.CreateDirectory(Data);
        Directory.CreateDirectory(Logs);
        Directory.CreateDirectory(Browser);
    }

    public static void Log(string message)
    {
        try
        {
            lock (LogLock)
            {
                var path = Path.Combine(Logs, "lasso.log");
                if (File.Exists(path) && new FileInfo(path).Length > 5 * 1024 * 1024)
                    File.Move(path, path + ".1", true);
                File.AppendAllText(path, $"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}

/// <summary>What Tab does with a source that can be shared.</summary>
internal enum InsertionMode { Plain, Ask, Share }
internal enum Appearance { System, Light, Dark }

/// <summary>Everything this PC remembers about how Lasso looks and behaves. The library itself is the server's.</summary>
internal sealed class HostSettings
{
    private static HostSettings? current;
    public static HostSettings Current => current ??= Load();
    /// <summary>Raised after any change, on the thread that made it.</summary>
    public static event Action? Changed;

    /// <summary>Suggest While Typing. On from the start, as on the Mac; the first-run page says so.</summary>
    public bool? SuggestWhileTyping { get; set; }
    /// <summary>The older switch, off unless it was turned on. Read once.</summary>
    public bool? AssistEnabled { get; set; }
    public double Width { get; set; } = 1180;
    public double Height { get; set; } = 780;
    public InsertionMode Insertion { get; set; }
    public Appearance Appearance { get; set; }
    public Dictionary<string, string> FolderColors { get; set; } = [];
    public string DefaultFolderColor { get; set; } = FolderColor.Blue.Hex;
    public string? LastCustomColor { get; set; }
    public List<string> AppsListed { get; set; } = [];
    public List<string> AppsOff { get; set; } = [];
    /// <summary>Where each listed app was last seen, for its name and icon.</summary>
    public Dictionary<string, string> AppPaths { get; set; } = [];
    public string? WriterAgent { get; set; }
    public bool MarksAiText { get; set; } = true;
    public bool RemembersAiCopies { get; set; } = true;
    /// <summary>Off until it is switched on, since it changes other tools' settings.</summary>
    public bool RecordsCodingTools { get; set; }
    public bool RecordOnly { get; set; }
    public bool PassageInsertsSource { get; set; }
    public bool Welcomed { get; set; }
    public bool TerminalCommandRemoved { get; set; }
    /// <summary>Null until tips were first noted: on a new PC, or after an update that brought them.</summary>
    public List<string>? TipsSeen { get; set; }
    public List<string> CollapsedSections { get; set; } = [];
    public string LoopSection { get; set; } = "changes";
    public bool LoopSidebarHidden { get; set; }
    public List<string> LoopPinned { get; set; } = [];
    public List<string> LoopRecents { get; set; } = [];
    public List<string> LoopOpenFolders { get; set; } = [];
    public LoopOrder LoopDirectoryOrder { get; set; }
    public string? LoopKind { get; set; }
    public bool LoopCards { get; set; }
    public bool LoopCompact { get; set; }
    public bool LoopToured { get; set; }
    public double LoopSidebarWidth { get; set; } = 264;
    public double LoopTerminalWidth { get; set; } = 520;
    public bool LoopTerminalOpen { get; set; }
    public double[]? LoopPlace { get; set; }
    /// <summary>Where Check a Document was last closed.</summary>
    public double[]? CheckPlace { get; set; }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool Suggests => (SuggestWhileTyping ?? true) && !RecordOnly;

    public FolderColor ColorOf(string? projectId) =>
        (projectId != null && FolderColors.TryGetValue(projectId, out var hex) ? FolderColor.Parse(hex) : null)
        ?? FolderColor.Parse(DefaultFolderColor) ?? FolderColor.Blue;

    private static HostSettings Load()
    {
        HostSettings loaded;
        try { loaded = JsonSerializer.Deserialize<HostSettings>(File.ReadAllText(HostPaths.Settings)) ?? new(); }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException) { return new(); }
        // Someone who had used the older app with suggestions off keeps them off.
        loaded.SuggestWhileTyping ??= loaded.AssistEnabled;
        loaded.AssistEnabled = null;
        return loaded;
    }

    public void Update(Action<HostSettings> change)
    {
        change(this);
        Save();
        Changed?.Invoke();
    }

    public void Save()
    {
        try
        {
            var temporary = HostPaths.Settings + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(this));
            File.Move(temporary, HostPaths.Settings, true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { HostPaths.Log($"Settings: {error.Message}"); }
    }
}
