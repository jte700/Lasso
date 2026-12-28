using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

/// <summary>What was pressed, for the parts of Lasso that follow typing.</summary>
internal readonly record struct KeyPress(int Key, KeyModifiers Modifiers, string? Characters, IntPtr Foreground);

/// <summary>
/// The keyboard, watched on a thread of its own. Windows holds every key in every app until this
/// answers, so it only looks at the state the UI thread last published and never waits for it.
/// </summary>
internal sealed class KeyHook : IDisposable
{
    private const uint WmQuit = 0x12;
    private readonly AssistNative.KeyboardProcedure callback;
    private readonly Action<KeyAction, KeyPress> perform;
    private readonly HashSet<uint> held = [], swallowed = [];
    private readonly ManualResetEventSlim started = new();
    private readonly Thread thread;
    private IntPtr hook;
    private uint threadId;
    private volatile KeyRoutingState state = new();
    private volatile bool suspended;

    /// <param name="perform">Called on the hook's thread, so it must only pass the work on.</param>
    internal KeyHook(Action<KeyAction, KeyPress> perform)
    {
        this.perform = perform;
        callback = Procedure;
        thread = new Thread(Pump) { IsBackground = true, Name = "Lasso keyboard", Priority = ThreadPriority.AboveNormal };
        thread.Start();
        started.Wait(TimeSpan.FromSeconds(3));
    }

    internal bool IsInstalled => hook != IntPtr.Zero;
    internal KeyRoutingState State { get => state; set => state = value; }
    /// <summary>Every key passes, such as in an app Lasso stays quiet in.</summary>
    internal bool Suspended { set => suspended = value; }

    private void Pump()
    {
        threadId = AssistNative.GetCurrentThreadId();
        hook = AssistNative.SetWindowsHookExW(AssistNative.WhKeyboardLl, callback, AssistNative.GetModuleHandleW(null), 0);
        started.Set();
        if (hook == IntPtr.Zero) return;
        while (AssistNative.GetMessageW(out _, IntPtr.Zero, 0, 0) > 0) { }
        AssistNative.UnhookWindowsHookEx(hook);
        hook = IntPtr.Zero;
    }

    private IntPtr Procedure(int code, IntPtr message, IntPtr data)
    {
        if (code >= 0 && Handle(message.ToInt32(), Marshal.PtrToStructure<AssistNative.KeyboardEvent>(data))) return new IntPtr(1);
        return AssistNative.CallNextHookEx(hook, code, message, data);
    }

    private bool Handle(int message, AssistNative.KeyboardEvent press)
    {
        if (press.ExtraInfo == AssistNative.OwnKeys) return false;
        if (message is AssistNative.WmKeyUp or AssistNative.WmSysKeyUp)
        {
            held.Remove(press.VirtualKey);
            // The app never saw this key go down, so it must not see it come up.
            return swallowed.Remove(press.VirtualKey);
        }
        var key = (int)press.VirtualKey;
        if (key is 0x10 or 0x11 or 0x12 or 0x5B or 0x5C or 0x14 or (>= 0xA0 and <= 0xA5)) return false;
        var repeated = !held.Add(press.VirtualKey);
        if (suspended) return false;

        // AltGr arrives as left Ctrl with right Alt. It types characters, so it is no shortcut.
        var altGr = AssistNative.Down(0xA5) && AssistNative.Down(0xA2);
        var modifiers = KeyModifiers.None;
        if (AssistNative.Down(AssistNative.VkShift)) modifiers |= KeyModifiers.Shift;
        if (!altGr && AssistNative.Down(AssistNative.VkControl)) modifiers |= KeyModifiers.Control;
        if (!altGr && AssistNative.Down(AssistNative.VkAlt)) modifiers |= KeyModifiers.Alt;
        if (AssistNative.Down(AssistNative.VkLWin) || AssistNative.Down(AssistNative.VkRWin)) modifiers |= KeyModifiers.Windows;
        var typing = (modifiers & ~KeyModifiers.Shift) == 0;
        var characters = typing ? AssistNative.Characters(press.VirtualKey, press.ScanCode, modifiers != 0, altGr) : null;

        var decision = KeyRouter.Decide(key, (int)press.ScanCode, modifiers, false, repeated, state, characters);
        if (decision.Action.Command != KeyCommand.None)
            perform(decision.Action, new(key, modifiers, characters, AssistNative.GetForegroundWindow()));
        if (!decision.Swallow) return false;
        swallowed.Add(press.VirtualKey);
        if (modifiers.HasFlag(KeyModifiers.Alt) && !repeated) AssistNative.MaskAltRelease();
        return true;
    }

    public void Dispose()
    {
        if (threadId != 0) AssistNative.PostThreadMessageW(threadId, WmQuit, IntPtr.Zero, IntPtr.Zero);
        thread.Join(TimeSpan.FromSeconds(1));
        started.Dispose();
    }
}
