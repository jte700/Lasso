using System;
using System.Security.Principal;
using System.Threading;
using System.IO;
using System.Text.Json;

namespace Lasso.Windows;

internal sealed class SingleInstance : IDisposable
{
    private readonly Mutex mutex;
    private readonly EventWaitHandle activation;
    private RegisteredWaitHandle? registration;
    public bool IsFirst { get; }
    /// <summary>Names shared by every copy this person runs.</summary>
    internal static readonly string Prefix = @"Local\Lasso.Windows." + (WindowsIdentity.GetCurrent().User?.Value ?? Environment.UserName);
    internal static bool IsRunning { get { if (!Mutex.TryOpenExisting(Prefix + ".Instance", out var running)) return false; running.Dispose(); return true; } }

    public SingleInstance()
    {
        activation = new EventWaitHandle(false, EventResetMode.AutoReset, Prefix + ".Activate");
        mutex = new Mutex(true, Prefix + ".Instance", out bool created);
        IsFirst = created;
    }

    /// <summary>Tells the copy already running that Lasso was opened again.</summary>
    public void Wake() => activation.Set();

    public void OnActivation(Action callback) => registration = ThreadPool.RegisterWaitForSingleObject(
        activation, (_, timedOut) => { if (!timedOut) callback(); }, null, Timeout.Infinite, false);

    public void Dispose()
    {
        registration?.Unregister(null);
        if (IsFirst) mutex.ReleaseMutex();
        mutex.Dispose();
        activation.Dispose();
    }
}

/// <summary>Files another copy was opened with, left for the one that is running to check.</summary>
internal static class SentFiles
{
    private static readonly string Note = Path.Combine(HostPaths.Root, "sent-files.json");

    internal static void Leave(string[] paths)
    {
        try { File.WriteAllText(Note, JsonSerializer.Serialize(paths)); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { HostPaths.Log("Sent files: " + error.Message); }
    }

    internal static string[]? Take()
    {
        try
        {
            if (!File.Exists(Note)) return null;
            var (left, text) = (File.GetLastWriteTimeUtc(Note), File.ReadAllText(Note));
            File.Delete(Note);
            // A note nobody took, because Lasso stopped just then, is not acted on days later.
            return DateTime.UtcNow - left > TimeSpan.FromMinutes(2) ? null : JsonSerializer.Deserialize<string[]>(text) is { Length: > 0 } paths ? paths : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { HostPaths.Log("Sent files: " + error.Message); return null; }
    }
}
