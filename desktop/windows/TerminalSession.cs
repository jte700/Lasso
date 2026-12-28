using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Threading;
using Lasso.Windows.Core;
using Microsoft.Win32.SafeHandles;

namespace Lasso.Windows;

/// <summary>
/// The lasso shell behind The Loop's terminal pane, run by the app's own Node in a Windows pseudoconsole. It starts
/// the first time the pane shows and keeps running while Lasso does. Mirrors LoopTerminalSession.
/// </summary>
internal sealed class TerminalSession : IDisposable
{
    private const uint PseudoConsoleAttribute = 0x00020016, ExtendedStartup = 0x00080000, UnicodeEnvironment = 0x00000400;
    [StructLayout(LayoutKind.Sequential)] private struct Coord { public short X, Y; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo { public int Size; public IntPtr Reserved, Desktop, Title; public int X, Y, Width, Height, Columns, Rows, Fill, Flags; public short Show, Reserved2; public IntPtr Reserved3, Input, Output, Error, Attributes; }
    [StructLayout(LayoutKind.Sequential)] private struct ProcessInformation { public IntPtr Process, Thread; public int ProcessId, ThreadId; }
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr security, int size);
    [DllImport("kernel32.dll")] private static extern int CreatePseudoConsole(Coord size, SafeFileHandle input, SafeFileHandle output, uint flags, out IntPtr console);
    [DllImport("kernel32.dll")] private static extern int ResizePseudoConsole(IntPtr console, Coord size);
    [DllImport("kernel32.dll")] private static extern void ClosePseudoConsole(IntPtr console);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessW(string application, StringBuilder command, IntPtr process, IntPtr thread, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation made);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr handle, uint wait);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

    private readonly Dispatcher ui = Dispatcher.CurrentDispatcher;
    private readonly object writing = new();
    private IntPtr console;
    private FileStream? input;
    private int turn;
    private bool disposed;

    internal TerminalScreen Screen { get; } = new();
    internal bool Running { get; private set; }
    /// <summary>Whether a shell has been started at all, so showing the pane again never starts another.</summary>
    internal bool Begun { get; private set; }
    internal event Action? Changed;

    internal TerminalSession() => Screen.Reply += Send;

    internal void StartIfNew(int columns, int rows) { if (!Begun) Start(columns, rows); }
    internal void Restart(int columns, int rows) { if (Running) return; Screen.BeginAfresh(); Start(columns, rows); }

    private void Start(int columns, int rows)
    {
        if (Running || disposed) return;
        Begun = true;
        Screen.Resize(columns, rows);
        var script = Path.Combine(ServerProcess.AppFolder, "src", "cli", "main.js");
        if (!File.Exists(ServerProcess.NodePath) || !File.Exists(script)) { Say("The lasso command is not in this copy of Lasso."); return; }
        try { Run(script, columns, rows); }
        catch (Exception error) when (error is Win32Exception or IOException or EntryPointNotFoundException) { Say($"Couldn’t start the lasso shell: {error.Message}"); return; }
        Changed?.Invoke();
    }

    private void Run(string script, int columns, int rows)
    {
        if (!CreatePipe(out var childInput, out var writer, IntPtr.Zero, 0)) throw new Win32Exception();
        if (!CreatePipe(out var reader, out var childOutput, IntPtr.Zero, 0)) { childInput.Dispose(); writer.Dispose(); throw new Win32Exception(); }
        var result = CreatePseudoConsole(new() { X = (short)columns, Y = (short)rows }, childInput, childOutput, 0, out var made);
        childInput.Dispose();
        childOutput.Dispose();
        if (result != 0) { writer.Dispose(); reader.Dispose(); throw new Win32Exception(result); }

        IntPtr list = IntPtr.Zero, size = IntPtr.Zero, environment = IntPtr.Zero;
        ProcessInformation process;
        try
        {
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            list = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(list, 1, 0, ref size) || !UpdateProcThreadAttribute(list, 0, (IntPtr)PseudoConsoleAttribute, made, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
            var startup = new StartupInfo { Size = Marshal.SizeOf<StartupInfo>(), Attributes = list, Flags = 0x100 };
            environment = Marshal.StringToHGlobalUni(EnvironmentBlock());
            var command = new StringBuilder($"\"{ServerProcess.NodePath}\" --disable-warning=ExperimentalWarning \"{script}\"");
            if (!CreateProcessW(ServerProcess.NodePath, command, IntPtr.Zero, IntPtr.Zero, false, ExtendedStartup | UnicodeEnvironment, environment, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ref startup, out process)) throw new Win32Exception();
        }
        catch { writer.Dispose(); reader.Dispose(); ClosePseudoConsole(made); throw; }
        finally
        {
            if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
            if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
        }
        CloseHandle(process.Thread);
        (console, input, Running) = (made, new(writer, FileAccess.Write, 1), true);
        var mine = ++turn;
        new Thread(() => Read(new(reader, FileAccess.Read, 1))) { IsBackground = true, Name = "Lasso terminal" }.Start();
        new Thread(() =>
        {
            WaitForSingleObject(process.Process, uint.MaxValue);
            CloseHandle(process.Process);
            ui.BeginInvoke(() => { if (mine == turn) Finish(); });
        }) { IsBackground = true, Name = "Lasso terminal end" }.Start();
    }

    /// <summary>The person's own surroundings with what the shell is told of the pane, and nothing of the server's.</summary>
    private static string EnvironmentBlock()
    {
        var all = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables()) all[(string)entry.Key] = (string?)entry.Value ?? "";
        foreach (var name in new[] { "NO_COLOR", "LASSO_API_TOKEN", "LASSO_DRIVE_TOKEN", "LASSO_DESKTOP_NONCE", "LASSO_SECRETS_KEY" }) all.Remove(name);
        (all["TERM"], all["COLORTERM"], all["TERM_PROGRAM"], all["LASSO_DATA_DIR"]) = ("xterm-256color", "truecolor", "Lasso", HostPaths.Data);
        return string.Concat(all.Select(entry => $"{entry.Key}={entry.Value}\0")) + "\0";
    }

    private void Read(FileStream output)
    {
        var buffer = new byte[16_384];
        using (output)
            try
            {
                for (int count; (count = output.Read(buffer, 0, buffer.Length)) > 0;)
                {
                    var data = buffer[..count];
                    ui.BeginInvoke(() => { Screen.Feed(data); Changed?.Invoke(); });
                }
            }
            catch (Exception error) when (error is IOException or ObjectDisposedException or OperationCanceledException) { }
    }

    /// <summary>Writes what the person typed or pasted to the shell.</summary>
    internal void Send(string text)
    {
        if (!Running || input is not { } stream) return;
        var data = Encoding.UTF8.GetBytes(text);
        // A shell that is not reading would hold up the window, so a long paste is written beside it.
        ThreadPool.QueueUserWorkItem(_ => { lock (writing) try { stream.Write(data); stream.Flush(); } catch (Exception error) when (error is IOException or ObjectDisposedException) { } });
    }
    internal void Paste(string text) { text = text.Replace("\r\n", "\n"); Send(Screen.BracketedPaste ? $"\u001b[200~{text}\u001b[201~" : text.Replace('\n', '\r')); }

    internal void Resize(int columns, int rows)
    {
        if (columns == Screen.Columns && rows == Screen.Rows) return;
        Screen.Resize(columns, rows);
        if (Running) ResizePseudoConsole(console, new() { X = (short)columns, Y = (short)rows });
        Changed?.Invoke();
    }

    private void Finish()
    {
        if (!Running) return;
        Shut();
        Say("The lasso shell ended. Press Enter to start it again.");
    }

    /// <summary>Closing the pseudoconsole ends the shell in it, as closing a terminal window does.</summary>
    private void Shut()
    {
        Running = false;
        var (old, stream) = (console, input);
        (console, input) = (IntPtr.Zero, null);
        // Closing waits for what is still being written to be read, which the reading thread hands to this one.
        if (old != IntPtr.Zero) ThreadPool.QueueUserWorkItem(_ => { ClosePseudoConsole(old); stream?.Dispose(); });
    }

    private void Say(string words) { Screen.MoveBelowContent(); Screen.Feed($"\u001b[0m\u001b[2m{words}\u001b[0m\r\n"); Changed?.Invoke(); }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        turn++;
        if (!Running) return;
        Running = false;
        // Lasso is quitting: end the shell before the process goes.
        ClosePseudoConsole(console);
        console = IntPtr.Zero;
        try { input?.Dispose(); } catch (IOException) { }
    }
}
