using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using Lasso.Windows.Ui;
using Microsoft.Win32;

namespace Lasso.Windows;

/// <summary>
/// Lasso starts with Windows through a small copy of itself, which also starts it again on Ctrl+L once
/// it has quit. It holds that key only while Lasso is not running. Mirrors LaunchHelper and LassoLauncher.
/// </summary>
internal static class Launcher
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run", ApprovedKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", Name = "Lasso";
    private static string Program => Environment.ProcessPath ?? "";
    private static bool Lasting => Path.GetFileName(Program).Equals("Lasso.exe", StringComparison.OrdinalIgnoreCase);

    internal static bool IsOn => Read(RunKey) is string command && command.Contains(Program, StringComparison.OrdinalIgnoreCase) && Read(ApprovedKey) is not byte[] { Length: > 0 } approved || Read(RunKey) != null && Read(ApprovedKey) is byte[] { Length: > 0 } kept && (kept[0] & 1) == 0;
    internal static string Note => IsOn ? "Lasso starts when you sign in, and Ctrl+L starts it again after you quit." : "Windows is set not to start Lasso when you sign in. Switch Lasso on under Startup apps, so it starts with Windows and Ctrl+L can start it after you quit.";

    private static object? Read(string path)
    {
        try { using var key = Registry.CurrentUser.OpenSubKey(path); return key?.GetValue(Name); }
        catch (Exception error) when (error is SecurityException or IOException or UnauthorizedAccessException) { return null; }
    }

    /// <summary>Registers this copy and starts its helper. A person's own choice in Startup apps is left as it is.</summary>
    internal static void Register()
    {
        if (!Lasting) return;
        try { using var key = Registry.CurrentUser.CreateSubKey(RunKey); key.SetValue(Name, $"\"{Program}\" --launcher"); }
        catch (Exception error) when (error is SecurityException or IOException or UnauthorizedAccessException) { HostPaths.Log("Startup: " + error.Message); }
        StartHelper();
        System.Threading.Tasks.Task.Run(PlaceSendTo);
    }

    /// <summary>
    /// Explorer's Send to menu checks a document with Lasso. Windows lets no app take files dropped on its
    /// notification-area icon, which is how the Mac app is given them.
    /// </summary>
    private static string SendTo => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.SendTo), "Lasso, Check a Document.lnk");
    private static void PlaceSendTo()
    {
        try
        {
            if (Type.GetTypeFromProgID("WScript.Shell") is not { } kind || Activator.CreateInstance(kind) is not { } made) return;
            dynamic shell = made;
            dynamic link = shell.CreateShortcut(SendTo);
            if (string.Equals((string)link.TargetPath, Program, StringComparison.OrdinalIgnoreCase)) return;
            (link.TargetPath, link.Arguments, link.IconLocation, link.Description) = (Program, "--check", Program + ",0", "See who wrote each part of a document");
            link.Save();
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or IOException or UnauthorizedAccessException or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException) { HostPaths.Log("Send to: " + error.Message); }
    }

    private static void StartHelper()
    {
        try { Process.Start(new ProcessStartInfo(Program, "--launcher") { UseShellExecute = false })?.Dispose(); }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException) { HostPaths.Log("Startup: " + error.Message); }
    }

    internal static void Fix()
    {
        Register();
        if (!IsOn) SourceSettings("ms-settings:startupapps");
    }

    private static void SourceSettings(string page)
    {
        try { Process.Start(new ProcessStartInfo(page) { UseShellExecute = true })?.Dispose(); }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException) { HostPaths.Log("Startup: " + error.Message); }
    }

    /// <summary>The helper itself: starts Lasso, then waits for it to quit and for Ctrl+L.</summary>
    internal static int RunHelper()
    {
        using var only = new Mutex(true, SingleInstance.Prefix + ".Launcher", out var first);
        if (!first) return 0;
        using var stop = new EventWaitHandle(false, EventResetMode.ManualReset, SingleInstance.Prefix + ".LauncherStop");
        HotKey? key = null;
        void Launch()
        {
            if (SingleInstance.IsRunning) return;
            try { Process.Start(new ProcessStartInfo(Program) { UseShellExecute = false })?.Dispose(); }
            catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException) { HostPaths.Log("Launcher: " + error.Message); }
        }
        Launch();
        var application = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var watch = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        watch.Tick += (_, _) =>
        {
            if (stop.WaitOne(0) || !File.Exists(Program)) { key?.Dispose(); application.Shutdown(); return; }
            if (SingleInstance.IsRunning) { key?.Dispose(); key = null; }
            else key ??= new(1, 0x4002, 0x4C, Launch); // Ctrl+L, without repeats
        };
        watch.Start();
        return application.Run();
    }

    /// <summary>Ends the helper and waits until it has let go of the program, for the installer.</summary>
    internal static int StopHelper()
    {
        if (!EventWaitHandle.TryOpenExisting(SingleInstance.Prefix + ".LauncherStop", out var stop)) return 0;
        using (stop) stop.Set();
        for (var tries = 0; tries < 50 && Mutex.TryOpenExisting(SingleInstance.Prefix + ".Launcher", out var held); tries++) { held.Dispose(); Thread.Sleep(100); }
        return 0;
    }

    /// <summary>Undoes everything outside the install folder, for the uninstaller.</summary>
    internal static int RemoveIntegration()
    {
        StopHelper();
        try { using var key = Registry.CurrentUser.OpenSubKey(RunKey, writable: true); key?.DeleteValue(Name, false); }
        catch (Exception error) when (error is SecurityException or IOException or UnauthorizedAccessException) { HostPaths.Log("Startup: " + error.Message); }
        try { File.Delete(SendTo); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { HostPaths.Log("Send to: " + error.Message); }
        if (HostSettings.Current.RecordsCodingTools) TerminalCommand.ApplyHooks(false).Wait(TimeSpan.FromSeconds(20));
        TerminalCommand.Unlink();
        return 0;
    }
}

internal enum CommandState { Installed, Absent, Other, Unavailable }

/// <summary>The `lasso` terminal command: a folder of this install put on the person's own PATH. Mirrors TerminalCommand.</summary>
internal static class TerminalCommand
{
    private const string What = "Type lasso in Terminal to ask where any file came from and who changed it.";
    private static readonly string Folder = Path.Combine(AppContext.BaseDirectory, "bin");
    private static string Script => Path.Combine(Folder, "lasso.cmd");

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);

    private static string[] OnPath => (Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User) ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries);
    private static bool Same(string a, string b) => a.Trim('"').TrimEnd('\\').Equals(b.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

    internal static CommandState State
    {
        get
        {
            if (!File.Exists(Script)) return CommandState.Unavailable;
            if (OnPath.Any(folder => Same(folder, Folder))) return CommandState.Installed;
            return Elsewhere != null ? CommandState.Other : CommandState.Absent;
        }
    }

    private static string? Elsewhere => OnPath.Concat((Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine) ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries))
        .SelectMany(folder => new[] { ".exe", ".cmd", ".bat" }.Select(ending => Path.Combine(Environment.ExpandEnvironmentVariables(folder.Trim('"')), "lasso" + ending))).FirstOrDefault(file => File.Exists(file) && !Same(Path.GetDirectoryName(file)!, Folder));

    internal static string Note => State switch
    {
        CommandState.Installed => $"{What} It is in {Folder}.",
        CommandState.Other => $"Terminal already has a lasso command, at {Elsewhere}, so Lasso leaves it as it is.",
        _ => What,
    };

    internal static void PlaceAtLaunch() { if (!HostSettings.Current.TerminalCommandRemoved && State == CommandState.Absent) _ = Task.Run(() => Change(paths => [.. paths, Folder])); }
    internal static void Install() { HostSettings.Current.Update(settings => settings.TerminalCommandRemoved = false); if (State == CommandState.Absent) Change(paths => [.. paths, Folder]); }
    internal static void Remove() { HostSettings.Current.Update(settings => settings.TerminalCommandRemoved = true); Unlink(); }
    internal static void Unlink() { if (OnPath.Any(folder => Same(folder, Folder))) Change(paths => paths.Where(folder => !Same(folder, Folder)).ToArray()); }

    private static void Change(Func<string[], string[]> change)
    {
        try
        {
            // Through the registry, so entries such as %USERPROFILE%\bin stay as the person wrote them.
            using var key = Registry.CurrentUser.CreateSubKey("Environment");
            var raw = key.GetValue("Path", "", RegistryValueOptions.DoNotExpandEnvironmentNames) as string ?? "";
            key.SetValue("Path", string.Join(';', change(raw.Split(';', StringSplitOptions.RemoveEmptyEntries))), RegistryValueKind.ExpandString);
            SendMessageTimeoutW(new IntPtr(0xFFFF), 0x1A, UIntPtr.Zero, "Environment", 2, 2000, out _); // New terminals see it without signing out.
        }
        catch (Exception error) when (error is SecurityException or IOException or UnauthorizedAccessException) { HostPaths.Log("Terminal command: " + error.Message); }
    }

    /// <summary>Adds Lasso's hook to the AI coding tools here, or takes it away.</summary>
    internal static Task ApplyHooks(bool on) => Task.Run(() =>
    {
        if (!File.Exists(ServerProcess.NodePath)) return;
        try
        {
            var start = new ProcessStartInfo(ServerProcess.NodePath) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (var part in new[] { "--disable-warning=ExperimentalWarning", Path.Combine(ServerProcess.AppFolder, "src", "cli", "main.js"), "hooks", on ? "sync" : "remove" }) start.ArgumentList.Add(part);
            start.Environment["LASSO_DATA_DIR"] = HostPaths.Data;
            using var process = Process.Start(start)!;
            var errors = process.StandardError.ReadToEndAsync();
            var said = process.StandardOutput.ReadToEnd() + errors.Result;
            process.WaitForExit();
            if (process.ExitCode != 0) HostPaths.Log("AI tool hooks: " + said);
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException or IOException) { HostPaths.Log("AI tool hooks: " + error.Message); }
    });
}
